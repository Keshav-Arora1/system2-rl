/**
 * The skill graph: what SYSTEM2-RL learns, stored in Relate itself.
 *
 *   (:State {key, domain, goal})-[:STEP {action, args, n, w, cost}]->(:State)
 *   (:State)-[:TRIED {action, args, n, w}]->(:State)
 *
 * - A `State` is a world up to renaming (its canonical key, see canonical.ts),
 *   goal facts included, so different goals never share a key.
 * - `STEP` edges are moves that were part of a verified solution. Any state
 *   with a STEP path to a `goal` state can be solved by replaying that path:
 *   zero model calls and zero search forks. Arguments are stored as canonical
 *   positions ("#3"), so renamed copies of a problem replay too.
 * - `TRIED` edges are moves that were explored from a state on a solution
 *   path but did not lead to the solution. Later searches rank them lower.
 * - `n` counts how often a move was recorded, `w` how often it was on the
 *   winning path. `w / n` is a tabular value estimate that accumulates across
 *   runs. The language model's weights never change; this graph does.
 *
 * Every reuse is replayed through the domain rules before it counts.
 */
import type { GraphDb } from "@s2rl/relate";
import { canonicalize, liftCall, lowerCall, type CanonicalForm } from "./canonical.ts";
import type { WorldRuntime, WorldStatus } from "./runtime.ts";
import { loadSnapshot, readSnapshot } from "./snapshot.ts";
import type { ActionCall, DomainSpec, WorldSnapshot } from "./types.ts";

export interface SkillSolve {
  plan: ActionCall[];
  /** True when the replay passed every rule and reached the goal. */
  verified: boolean;
  final: WorldSnapshot;
  status: WorldStatus;
}

export interface SkillHints {
  /** Moves on a recorded solution from this state (tried first, no model needed). */
  good: ActionCall[];
  /** Moves explored from this state that did not lead to the solution. */
  weak: ActionCall[];
}

export interface SkillStats {
  states: number;
  goals: number;
  steps: number;
  tried: number;
  wins: number;
  byDomain: Record<string, number>;
}

export interface Alternative {
  /** Index into `states` of the state the move was explored from. */
  index: number;
  call: ActionCall;
  to: WorldSnapshot;
}

// Relate caps explicit path bounds at 500 hops by default (a stack-safety limit).
const SHORTEST_TO_GOAL = `MATCH p = SHORTEST 1 (s:State {key: $key})-[:STEP]->{1,450}(g:State {goal: true})
RETURN [r IN relationships(p) | [r.action, r.args, endNode(r).key]] AS steps`;

const RECORD_STEPS = `UNWIND $rows AS r
MERGE (a:State {key: r.from}) ON CREATE SET a.domain = $domain, a.goal = false
MERGE (b:State {key: r.to}) ON CREATE SET b.domain = $domain, b.goal = false
MERGE (a)-[s:STEP {action: r.action, args: r.args}]->(b)
ON CREATE SET s.n = 0, s.w = 0, s.cost = r.cost
SET s.n = s.n + 1, s.w = s.w + 1
RETURN count(s) AS recorded`;

const RECORD_TRIED = `UNWIND $rows AS r
MERGE (a:State {key: r.from}) ON CREATE SET a.domain = $domain, a.goal = false
MERGE (b:State {key: r.to}) ON CREATE SET b.domain = $domain, b.goal = false
MERGE (a)-[t:TRIED {action: r.action, args: r.args}]->(b)
ON CREATE SET t.n = 0, t.w = 0
SET t.n = t.n + 1
RETURN count(t) AS recorded`;

const MARK_GOAL = `MATCH (g:State {key: $key}) SET g.goal = true RETURN count(g) AS marked`;

const MOVES_FROM = `MATCH (s:State {key: $key})-[r:STEP|TRIED]->()
RETURN type(r) AS kind, r.action AS action, r.args AS args, r.n AS n, r.w AS w
ORDER BY kind, w DESC, n DESC LIMIT 12`;

export class SkillMemory {
  readonly db: GraphDb;
  #ready = false;
  readonly #forms = new Map<string, CanonicalForm>();

  constructor(db: GraphDb) {
    this.db = db;
  }

  /** Canonical key of a world for a domain, cached per exact snapshot object. */
  keyOf(domain: DomainSpec, world: WorldSnapshot): { key: string; form: CanonicalForm } {
    const form = canonicalize(world, domain.identityProps ?? []);
    return { key: `${domain.id}:${form.key}`, form };
  }

  /**
   * Find a recorded solution from `world` and replay it through the rules.
   * Returns null when the graph knows no path from this state.
   */
  solveFrom(runtime: WorldRuntime, world: WorldSnapshot): SkillSolve | null {
    this.#init();
    const domain = runtime.domain;
    const { key, form } = this.keyOf(domain, world);
    const rows = this.db.run<{ steps: Array<[string, string, string]> }>(SHORTEST_TO_GOAL, {
      key,
    }).rows;
    const steps = rows[0]?.steps;
    if (!steps || steps.length === 0) return null;

    let consistent = true;
    const replay = runtime.replayWith(
      world,
      (current, i) => {
        const step = steps[i];
        if (!step) return null;
        let f = form;
        if (i > 0) {
          const now = this.keyOf(domain, current);
          if (now.key !== steps[i - 1]?.[2]) {
            consistent = false;
            return null;
          }
          f = now.form;
        }
        const spec = domain.actions.find((a) => a.name === step[0]);
        if (!spec) {
          consistent = false;
          return null;
        }
        const lowered = lowerCall(
          { action: step[0], args: JSON.parse(step[1]) as Record<string, string | number> },
          spec,
          f,
        );
        if (!lowered) consistent = false;
        return lowered;
      },
      { maxSteps: steps.length },
    );
    const verified = consistent && replay.solved && replay.steps.length === steps.length;
    return {
      plan: replay.steps.filter((s) => s.ok).map((s) => s.call),
      verified,
      final: replay.final,
      status: replay.status,
    };
  }

  /** Moves the graph knows from `world`: winners first, plus explored non-winners to rank lower. */
  hints(runtime: WorldRuntime, world: WorldSnapshot): SkillHints {
    this.#init();
    const domain = runtime.domain;
    const { key, form } = this.keyOf(domain, world);
    const rows = this.db.run<{ kind: string; action: string; args: string; n: number; w: number }>(
      MOVES_FROM,
      {
        key,
      },
    ).rows;
    const good: ActionCall[] = [];
    const weak: ActionCall[] = [];
    for (const row of rows) {
      const spec = domain.actions.find((a) => a.name === row.action);
      if (!spec) continue;
      const call = lowerCall(
        { action: row.action, args: JSON.parse(row.args) as Record<string, string | number> },
        spec,
        form,
      );
      if (!call) continue;
      if (row.kind === "STEP" && row.w > 0) good.push(call);
      else weak.push(call);
    }
    return { good, weak };
  }

  /**
   * Record a verified solution. `states[i]` is the world before `calls[i]`;
   * `states` has one more entry than `calls` (the final, goal-satisfying world).
   */
  recordPath(
    domain: DomainSpec,
    states: WorldSnapshot[],
    calls: ActionCall[],
    alternatives: Alternative[] = [],
  ): number {
    this.#init();
    if (states.length !== calls.length + 1) {
      throw new Error(`recordPath: expected ${calls.length + 1} states, got ${states.length}`);
    }
    const keyed = states.map((s) => this.keyOf(domain, s));
    const rows = calls.map((call, i) => {
      const spec = domain.actions.find((a) => a.name === call.action);
      if (!spec) throw new Error(`recordPath: unknown action ${call.action}`);
      return {
        from: (keyed[i] as { key: string }).key,
        to: (keyed[i + 1] as { key: string }).key,
        action: call.action,
        args: JSON.stringify(liftCall(call, spec, (keyed[i] as { form: CanonicalForm }).form).args),
        cost: spec.cost ?? 1,
      };
    });
    if (rows.length > 0) this.db.run(RECORD_STEPS, { rows, domain: domain.id });
    const goal = keyed[keyed.length - 1];
    if (goal) this.db.run(MARK_GOAL, { key: goal.key });

    const tried = alternatives.flatMap((alt) => {
      const from = keyed[alt.index];
      const spec = domain.actions.find((a) => a.name === alt.call.action);
      if (!from || !spec) return [];
      const to = this.keyOf(domain, alt.to).key;
      if (to === keyed[alt.index + 1]?.key) return [];
      return [
        {
          from: from.key,
          to,
          action: alt.call.action,
          args: JSON.stringify(liftCall(alt.call, spec, from.form).args),
        },
      ];
    });
    if (tried.length > 0) this.db.run(RECORD_TRIED, { rows: tried, domain: domain.id });
    return rows.length;
  }

  stats(): SkillStats {
    this.#init();
    const states = this.db.run<{ c: number; g: number }>(
      "MATCH (s:State) RETURN count(s) AS c, sum(CASE WHEN s.goal THEN 1 ELSE 0 END) AS g",
    ).rows[0];
    const steps = this.db.run<{ c: number; w: number }>(
      "MATCH ()-[r:STEP]->() RETURN count(r) AS c, coalesce(sum(r.w), 0) AS w",
    ).rows[0];
    const tried = this.db.run<{ c: number }>("MATCH ()-[r:TRIED]->() RETURN count(r) AS c").rows[0];
    const byDomainRows = this.db.run<{ d: string; c: number }>(
      "MATCH (s:State) RETURN s.domain AS d, count(s) AS c ORDER BY d",
    ).rows;
    return {
      states: Number(states?.c ?? 0),
      goals: Number(states?.g ?? 0),
      steps: Number(steps?.c ?? 0),
      wins: Number(steps?.w ?? 0),
      tried: Number(tried?.c ?? 0),
      byDomain: Object.fromEntries(byDomainRows.map((r) => [r.d, Number(r.c)])),
    };
  }

  /** The whole skill graph as a snapshot (for JSON persistence and the UI). */
  exportSnapshot(): WorldSnapshot {
    return readSnapshot(this.db);
  }

  /** Load a previously exported skill graph into this (empty) memory. */
  importSnapshot(snapshot: WorldSnapshot): void {
    loadSnapshot(this.db, snapshot);
    this.#ready = false;
    this.#init();
  }

  clear(): void {
    this.db.reset();
    this.#ready = false;
  }

  #init(): void {
    if (this.#ready) return;
    this.db.run("CREATE INDEX skill_state_key IF NOT EXISTS FOR (s:State) ON (s.key)");
    this.#ready = true;
    this.#forms.clear();
  }
}
