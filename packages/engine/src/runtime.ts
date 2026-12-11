/**
 * WorldRuntime: evaluates candidate actions against a world, using Relate.
 *
 * For each candidate it runs this pipeline and stops at the first failure:
 *
 *   shape check (no database)  ->  preconditions in the PARENT world
 *   ->  fork  ->  effects  ->  invariants and policies  ->  read child, goal, heuristic
 *
 * Preconditions run before forking, so impossible moves cost a single cheap
 * query and no copy at all. Only candidates that pass get a fork: on the
 * native backend a fork is a transaction that is rolled back; on WebAssembly
 * it is a pooled `:memory:` database loaded from the parent snapshot.
 */
import {
  CypherError,
  WasmTrapError,
  type GraphDb,
  type GraphEngine,
  type Params,
} from "@s2rl/relate";
import { checkCallShape } from "./calls.ts";
import { exactKey, loadSnapshot, normalizeSnapshot, readSnapshot } from "./snapshot.ts";
import type {
  ActionCall,
  ActionSpec,
  DomainSpec,
  EvalTiming,
  PropValue,
  PruneReason,
  RuleSpec,
  Verdict,
  WorldSnapshot,
} from "./types.ts";

const now = (): number => globalThis.performance.now();

const READ_RELS_OF_TYPES = `MATCH (a)-[r]->(b) WHERE type(r) IN $types
RETURN type(r) AS type, a.key AS from, b.key AS to, properties(r) AS props`;
const READ_NODE_PROPS = `MATCH (n) RETURN n.key AS key, [p IN $props | n[p]] AS values`;
const DELETE_RELS_OF_TYPES = `MATCH ()-[r]->() WHERE type(r) IN $types DELETE r`;
const CREATE_RELS_BY_KEY = `UNWIND $rels AS r
MATCH (a {key: r.from}), (b {key: r.to})
CREATE (a)-[x:$(r.type)]->(b) SET x = r.props`;
const RESTORE_NODE_PROPS = `UNWIND $nodes AS n MATCH (x {key: n.key}) SET x += n.props`;

export type ForkMode = "transaction" | "restore" | "copy";

export interface RuntimeCounters {
  /** Forks created (loads into a fresh database or speculative transactions). */
  forks: number;
  /** Snapshot loads into a database. */
  loads: number;
  /** Cypher statements executed. */
  statements: number;
  /** Total time spent inside the runtime, in milliseconds. */
  ms: number;
}

export interface WorldStatus {
  met: number;
  total: number;
  done: boolean;
  h: number;
}

export interface ReplayStep {
  call: ActionCall;
  ok: boolean;
  reason?: PruneReason;
  /** World after this step (only for successful steps). */
  after?: WorldSnapshot;
}

export interface ReplayResult {
  /** Every step passed its rules. */
  valid: boolean;
  /** Valid and the goal holds at the end. */
  solved: boolean;
  steps: ReplayStep[];
  failedAt: number | null;
  failure: PruneReason | null;
  final: WorldSnapshot;
  status: WorldStatus;
  cost: number;
}

export interface RuntimeOptions {
  /** Max databases kept warm for reuse (default 8). */
  poolSize?: number;
  /**
   * Use the domain's heuristic (default true). When false, the estimate of
   * moves left is just the number of goal facts not yet holding: the search
   * then knows only the rules and the goal, like most real agent tasks.
   */
  useHeuristic?: boolean;
  /** Max violation rows reported per rule (default 3). */
  maxViolations?: number;
}

export class WorldRuntime {
  readonly domain: DomainSpec;
  readonly engine: GraphEngine;
  readonly counters: RuntimeCounters = { forks: 0, loads: 0, statements: 0, ms: 0 };
  /** False when the runtime ignores the domain heuristic (goal facts only). */
  readonly usesHeuristic: boolean;
  readonly #actions: Map<string, ActionSpec>;
  readonly #pool: GraphDb[] = [];
  readonly #poolSize: number;
  readonly #maxViolations: number;
  #forceMode: ForkMode | null = null;

  constructor(engine: GraphEngine, domain: DomainSpec, options: RuntimeOptions = {}) {
    this.engine = engine;
    this.domain = domain;
    this.#actions = new Map(domain.actions.map((a) => [a.name, a]));
    this.#poolSize = options.poolSize ?? 8;
    this.usesHeuristic = options.useHeuristic ?? true;
    this.#maxViolations = options.maxViolations ?? 3;
  }

  action(name: string): ActionSpec | undefined {
    return this.#actions.get(name);
  }

  /**
   * How a fork is made on this backend and domain:
   *  - `transaction`: begin, try the move, roll back (native backend).
   *  - `restore`: try the move in the parent database, then put back only the
   *    parts the domain declares mutable (WebAssembly, domains with `mutable`).
   *  - `copy`: load the parent snapshot into a fresh pooled database.
   * All three give each candidate an isolated, throwaway world.
   */
  forkMode(db?: GraphDb): ForkMode {
    if (this.#forceMode) return this.#forceMode;
    const probe = db ?? this.#pool[0];
    if (probe?.supportsTransactions ?? this.engine.info.backend === "native") return "transaction";
    return this.domain.mutable ? "restore" : "copy";
  }

  /** Force a fork mode (tests use this to prove all modes agree). */
  setForkMode(mode: ForkMode | null): void {
    this.#forceMode = mode;
  }

  #restore(db: GraphDb, parent: WorldSnapshot): void {
    const mutable = this.domain.mutable;
    if (!mutable) throw new Error("restore fork mode needs a `mutable` declaration");
    const types = new Set(mutable.rels);
    this.#run(db, DELETE_RELS_OF_TYPES, { types: mutable.rels });
    const rels = parent.rels
      .filter((r) => types.has(r.type))
      .map((r) => ({ from: r.from, to: r.to, type: r.type, props: r.props }));
    if (rels.length > 0) this.#run(db, CREATE_RELS_BY_KEY, { rels });
    const props = mutable.nodeProps ?? [];
    if (props.length > 0) {
      const nodes = parent.nodes.map((n) => ({
        key: n.key,
        props: Object.fromEntries(props.map((p) => [p, n.props[p] ?? null])),
      }));
      this.#run(db, RESTORE_NODE_PROPS, { nodes });
    }
  }

  /** Evaluate every call from `parent`. Verdicts come back in the same order as the calls. */
  expand(parent: WorldSnapshot, calls: ActionCall[]): Verdict[] {
    const started = now();
    const verdicts = new Array<Verdict>(calls.length);
    const parentDb = this.#acquire();
    try {
      this.#load(parentDb, parent);
      const passed: Array<{ index: number; call: ActionCall; spec: ActionSpec; checkMs: number }> =
        [];
      calls.forEach((original, index) => {
        const t0 = now();
        const call: ActionCall = { action: original.action, args: { ...original.args } };
        const shape = checkCallShape(this.domain, call, parent);
        if (shape) {
          verdicts[index] = rejection(call, shape, { checkMs: now() - t0 });
          return;
        }
        const spec = this.#actions.get(call.action) as ActionSpec;
        const broken = this.#firstViolation(parentDb, spec.pre, call.args);
        const checkMs = now() - t0;
        if (broken) {
          verdicts[index] = rejection(call, broken, { checkMs });
          return;
        }
        passed.push({ index, call, spec, checkMs });
      });

      const mode = this.forkMode(parentDb);
      passed.forEach((entry, j) => {
        const isLast = j === passed.length - 1;
        const t0 = now();
        let db: GraphDb;
        if (mode === "transaction") {
          db = parentDb;
          db.begin();
        } else if (mode === "restore" || isLast) {
          db = parentDb;
        } else {
          db = this.#acquire();
          this.#load(db, parent);
        }
        this.counters.forks++;
        const forkMs = now() - t0;
        try {
          verdicts[entry.index] = this.#applyInFork(
            db,
            entry.call,
            entry.spec,
            { checkMs: entry.checkMs, forkMs },
            parent,
          );
        } finally {
          if (mode === "transaction") db.rollback();
          else if (mode === "restore") {
            if (!isLast) this.#restore(db, parent);
          } else if (!isLast) this.#release(db);
        }
      });
    } finally {
      this.#release(parentDb);
      this.counters.ms += now() - started;
    }
    return verdicts;
  }

  /** Evaluate a single call. */
  apply(world: WorldSnapshot, call: ActionCall): Verdict {
    return this.expand(world, [call])[0] as Verdict;
  }

  /** Goal progress and heuristic of a world. */
  status(world: WorldSnapshot): WorldStatus {
    const db = this.#acquire();
    try {
      this.#load(db, world);
      return this.#status(db, world);
    } finally {
      this.#release(db);
    }
  }

  /**
   * All legal calls from `world`, from each action's `enumerate` query, then
   * filtered through the full rule pipeline so the list is exactly the set of
   * moves that would survive. Actions without `enumerate` contribute nothing.
   */
  legalCalls(world: WorldSnapshot, verify = true): ActionCall[] {
    const db = this.#acquire();
    const candidates: ActionCall[] = [];
    try {
      this.#load(db, world);
      for (const spec of this.domain.actions) {
        if (!spec.enumerate) continue;
        const rows = this.#run(db, spec.enumerate).rows;
        for (const row of rows) {
          const args: Record<string, string | number> = {};
          for (const p of spec.params) {
            const v = row[p.name];
            if (typeof v === "string" || typeof v === "number") args[p.name] = v;
          }
          candidates.push({ action: spec.name, args });
        }
      }
    } finally {
      this.#release(db);
    }
    if (!verify) return candidates;
    return this.expand(world, candidates)
      .filter((v) => v.ok)
      .map((v) => v.call);
  }

  /**
   * Apply a whole plan in ONE database, checking every rule at every step.
   * This is how full plans from a model are judged, and how skills are
   * replayed: no search, no forks, stops at the first broken rule.
   */
  replay(world: WorldSnapshot, plan: ActionCall[], keepStates = false): ReplayResult {
    return this.replayWith(world, (_state, i) => plan[i] ?? null, {
      keepStates,
      maxSteps: plan.length,
    });
  }

  /**
   * Like `replay`, but each next move is produced from the current world by
   * `next` (return null to stop). Skills use this to turn canonical moves
   * back into concrete ones one step at a time.
   */
  replayWith(
    world: WorldSnapshot,
    next: (state: WorldSnapshot, index: number) => ActionCall | null,
    options: { keepStates?: boolean; maxSteps?: number } = {},
  ): ReplayResult {
    const keepStates = options.keepStates ?? false;
    const maxSteps = options.maxSteps ?? 10_000;
    const started = now();
    const db = this.#acquire();
    const steps: ReplayStep[] = [];
    let current = world;
    let cost = 0;
    try {
      this.#load(db, world);
      for (let i = 0; i < maxSteps; i++) {
        const original = next(current, i);
        if (original === null) break;
        const call: ActionCall = { action: original.action, args: { ...original.args } };
        const shape = checkCallShape(this.domain, call, current);
        const spec = this.#actions.get(call.action);
        const failure =
          shape ??
          (spec ? this.#firstViolation(db, spec.pre, call.args) : null) ??
          (spec ? this.#runEffects(db, spec, call) : null) ??
          this.#firstViolation(db, this.domain.invariants, {});
        if (failure) {
          steps.push({ call, ok: false, reason: failure });
          // Effects may already have run in `db`; report progress of the last legal world.
          const status = this.status(current);
          return {
            valid: false,
            solved: false,
            steps,
            failedAt: i,
            failure,
            final: current,
            status,
            cost,
          };
        }
        cost += spec?.cost ?? 1;
        current = this.#readChild(db, current);
        steps.push(keepStates ? { call, ok: true, after: current } : { call, ok: true });
      }
      const status = this.#status(db, current);
      return {
        valid: true,
        solved: status.done,
        steps,
        failedAt: null,
        failure: null,
        final: current,
        status,
        cost,
      };
    } finally {
      this.#release(db);
      this.counters.ms += now() - started;
    }
  }

  /** Close every pooled database. */
  dispose(): void {
    for (const db of this.#pool.splice(0)) db.close();
  }

  /**
   * Read the world after an action. With a `mutable` declaration only the
   * parts effects can change are read and patched onto the parent snapshot;
   * otherwise the whole world is read.
   */
  #readChild(db: GraphDb, parent: WorldSnapshot): WorldSnapshot {
    const mutable = this.domain.mutable;
    if (!mutable) {
      this.counters.statements += 2;
      return readSnapshot(db);
    }
    const types = new Set(mutable.rels);
    const rels = this.#run(db, READ_RELS_OF_TYPES, { types: mutable.rels }).rows.map((row) => ({
      type: String(row["type"]),
      from: String(row["from"]),
      to: String(row["to"]),
      props: { ...(row["props"] as Record<string, PropValue>) },
    }));
    let nodes = parent.nodes;
    const props = mutable.nodeProps ?? [];
    if (props.length > 0) {
      const values = new Map(
        this.#run(db, READ_NODE_PROPS, { props }).rows.map((row) => [
          String(row["key"]),
          row["values"] as PropValue[],
        ]),
      );
      nodes = parent.nodes.map((node) => {
        const v = values.get(node.key);
        if (!v) return node;
        const next: Record<string, PropValue> = { ...node.props };
        props.forEach((p, i) => {
          const value = v[i];
          if (value === null || value === undefined) delete next[p];
          else next[p] = value;
        });
        return { ...node, props: next };
      });
    }
    return normalizeSnapshot({
      nodes,
      rels: [...parent.rels.filter((r) => !types.has(r.type)), ...rels],
    });
  }

  #applyInFork(
    db: GraphDb,
    call: ActionCall,
    spec: ActionSpec,
    timing: { checkMs: number; forkMs: number },
    parent: WorldSnapshot,
  ): Verdict {
    const t0 = now();
    const effectFailure = this.#runEffects(db, spec, call);
    const effectMs = now() - t0;
    if (effectFailure) return rejection(call, effectFailure, { ...timing, effectMs });
    const t1 = now();
    const broken = this.#firstViolation(db, this.domain.invariants, {});
    if (broken) return rejection(call, broken, { ...timing, effectMs, readMs: now() - t1 });
    const child = this.#readChild(db, parent);
    const status = this.#status(db, child);
    const readMs = now() - t1;
    const cost = spec.cost ?? 1;
    return {
      ok: true,
      call,
      child,
      key: exactKey(child),
      met: status.met,
      total: status.total,
      h: status.h,
      done: status.done,
      cost,
      timing: finishTiming({ ...timing, effectMs, readMs }),
    };
  }

  #runEffects(db: GraphDb, spec: ActionSpec, call: ActionCall): PruneReason | null {
    try {
      for (const statement of spec.effect) this.#run(db, statement, call.args);
      return null;
    } catch (err) {
      if (err instanceof CypherError)
        return { kind: "engine-error", detail: err.message.split("\n")[0] ?? err.message };
      throw err;
    }
  }

  #firstViolation(db: GraphDb, rules: RuleSpec[], params: Params): PruneReason | null {
    for (const rule of rules) {
      let rows: Array<Record<string, unknown>>;
      try {
        rows = this.#run(db, rule.cypher, params).rows;
      } catch (err) {
        if (err instanceof WasmTrapError) throw err;
        if (err instanceof CypherError) {
          return {
            kind: "engine-error",
            detail: `rule ${rule.id} failed: ${err.message.split("\n")[0] ?? ""}`,
          };
        }
        throw err;
      }
      if (rows.length > 0) {
        const violations = rows
          .slice(0, this.#maxViolations)
          .map((row) =>
            typeof row["violation"] === "string" ? row["violation"] : JSON.stringify(row),
          );
        return { kind: rule.kind, ruleId: rule.id, text: rule.text, violations };
      }
    }
    return null;
  }

  /**
   * Goal progress (always Cypher) and heuristic (code fast path when the
   * domain provides one and a snapshot is at hand, Cypher otherwise).
   */
  #status(db: GraphDb, world?: WorldSnapshot): WorldStatus {
    const goalRow = this.#run(db, this.domain.goal.cypher).rows[0] ?? {};
    const met = Number(goalRow["met"] ?? 0);
    const total = Number(goalRow["total"] ?? 0);
    let h = Math.max(0, total - met);
    const heuristic = this.usesHeuristic ? this.domain.heuristic : undefined;
    if (heuristic?.fn && world) {
      h = heuristic.fn(world);
    } else if (heuristic) {
      const row = this.#run(db, heuristic.cypher).rows[0] ?? {};
      const value = Number(row["h"]);
      if (Number.isFinite(value)) h = value;
    }
    const done = total > 0 && met >= total;
    return { met, total, done, h: done ? 0 : h };
  }

  /** Heuristic computed by the domain's Cypher query (ignores any fast path). Used by consistency tests. */
  heuristicByCypher(world: WorldSnapshot): number | null {
    const heuristic = this.domain.heuristic;
    if (!heuristic) return null;
    const db = this.#acquire();
    try {
      this.#load(db, world);
      const value = Number(this.#run(db, heuristic.cypher).rows[0]?.["h"]);
      return Number.isFinite(value) ? value : null;
    } finally {
      this.#release(db);
    }
  }

  /** Full read of the world after applying `call` (ignores `mutable`). Used by consistency tests. */
  applyFullRead(world: WorldSnapshot, call: ActionCall): WorldSnapshot | null {
    const spec = this.#actions.get(call.action);
    if (!spec) return null;
    const db = this.#acquire();
    try {
      this.#load(db, world);
      if (this.#firstViolation(db, spec.pre, call.args)) return null;
      if (this.#runEffects(db, spec, call)) return null;
      return readSnapshot(db);
    } finally {
      this.#release(db);
    }
  }

  #run(db: GraphDb, cypher: string, params?: Params) {
    this.counters.statements++;
    return db.run(cypher, params);
  }

  #load(db: GraphDb, world: WorldSnapshot): void {
    this.counters.loads++;
    this.counters.statements++;
    loadSnapshot(db, world);
  }

  #acquire(): GraphDb {
    return this.#pool.pop() ?? this.engine.openMemory();
  }

  #release(db: GraphDb): void {
    if (this.#pool.length >= this.#poolSize) {
      db.close();
      return;
    }
    db.reset();
    this.#pool.push(db);
  }
}

function finishTiming(t: Partial<EvalTiming>): EvalTiming {
  const checkMs = t.checkMs ?? 0;
  const forkMs = t.forkMs ?? 0;
  const effectMs = t.effectMs ?? 0;
  const readMs = t.readMs ?? 0;
  return { checkMs, forkMs, effectMs, readMs, totalMs: checkMs + forkMs + effectMs + readMs };
}

function rejection(call: ActionCall, reason: PruneReason, t: Partial<EvalTiming>): Verdict {
  return { ok: false, call, reason, timing: finishTiming(t) };
}
