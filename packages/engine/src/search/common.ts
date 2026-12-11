/**
 * Shared machinery for every search strategy: configuration, nodes, budgets,
 * events, skill-graph shortcuts and result assembly. Strategies only decide
 * WHICH node to expand next; everything else lives here.
 */
import { WasmTrapError } from "@s2rl/relate";
import { callId, dedupeCalls, describeReason, formatCall } from "../calls.ts";
import type { EventSink, SearchEventBody, SolutionSource, StopReason } from "../events.ts";
import type { Proposer } from "../proposer.ts";
import { createRng } from "../rng.ts";
import type { WorldRuntime, WorldStatus } from "../runtime.ts";
import type { Alternative, SkillMemory } from "../skills.ts";
import { exactKey } from "../snapshot.ts";
import type { ActionCall, Problem, PruneReason, Rng, Survivor, WorldSnapshot } from "../types.ts";
import { addUsage, emptyUsage, type ModelUsage } from "../usage.ts";

export type StrategyName = "beam" | "best-first" | "puct";

export interface SearchConfig {
  strategy: StrategyName;
  /** Moves requested per expansion (the "K" in K forks). */
  k: number;
  /** Beam width: states kept per depth (beam), or children kept per node (best-first). */
  beamWidth: number;
  /** Longest plan considered. */
  maxDepth: number;
  /** Max proposer calls (model requests) for the whole search. */
  maxExpansions: number;
  /** Max forks evaluated for the whole search. */
  maxForks: number;
  /** Wall-clock limit in milliseconds. */
  maxWallMs: number;
  /** Stop when the proposer has spent this many dollars (list price). */
  maxCostUsd: number;
  /** Ask the proposer again at a node whose moves were all rejected (with the reasons). */
  retriesPerNode: number;
  /** Weight of the proposer's ranking versus the heuristic (0 = heuristic only). */
  priorWeight: number;
  /** Look up and record skills in the skill graph. */
  useSkills: boolean;
  recordSkills: boolean;
  /** Include full world snapshots in `child` events (needed by the UI). */
  traceStates: boolean;
  /** PUCT exploration constant. */
  cPuct: number;
  seed: number;
}

export const DEFAULT_SEARCH: SearchConfig = {
  strategy: "beam",
  k: 4,
  beamWidth: 2,
  maxDepth: 60,
  maxExpansions: 40,
  maxForks: 2000,
  maxWallMs: 10 * 60_000,
  maxCostUsd: 1,
  retriesPerNode: 1,
  priorWeight: 0.35,
  useSkills: true,
  recordSkills: true,
  traceStates: true,
  cPuct: 1.4,
  seed: 1,
};

export interface SearchNode {
  id: number;
  parent: SearchNode | null;
  call: ActionCall | null;
  state: WorldSnapshot;
  key: string;
  depth: number;
  /** Cost from the start. */
  g: number;
  /** Heuristic estimate of remaining cost. */
  h: number;
  met: number;
  total: number;
  done: boolean;
  /** Position of this move in the proposer's ranking (0 = its first choice). */
  rank: number;
  tried: ActionCall[];
  rejected: Array<{ call: ActionCall; why: string }>;
  expansions: number;
}

export interface SearchStats {
  expansions: number;
  proposerCalls: number;
  proposals: number;
  unparsable: number;
  /** Candidates that reached a fork (passed shape and preconditions). */
  forks: number;
  survivors: number;
  pruned: Record<PruneReason["kind"], number>;
  skillLookups: number;
  skillHits: number;
  replayedSteps: number;
  maxDepth: number;
  wallMs: number;
  /** Time inside Relate (checks, forks, reads). */
  engineMs: number;
  /** Mean time per fork, in milliseconds. */
  forkMsMean: number;
}

export interface SearchResult {
  problemId: string;
  solved: boolean;
  plan: ActionCall[];
  cost: number;
  source: SolutionSource | null;
  stopReason: StopReason;
  stopDetail?: string;
  stats: SearchStats;
  usage: ModelUsage;
  final: WorldSnapshot;
  finalStatus: WorldStatus;
}

export interface SearchInput {
  problem: Problem;
  runtime: WorldRuntime;
  proposer: Proposer;
  config?: Partial<SearchConfig>;
  skills?: SkillMemory;
  onEvent?: EventSink;
  signal?: AbortSignal;
}

const now = (): number => globalThis.performance.now();

function emptyPruned(): Record<PruneReason["kind"], number> {
  return {
    "unknown-action": 0,
    "bad-args": 0,
    precondition: 0,
    invariant: 0,
    policy: 0,
    cycle: 0,
    duplicate: 0,
    "engine-error": 0,
  };
}

export class StopSearch extends Error {
  readonly reason: StopReason;
  constructor(reason: StopReason, detail?: string) {
    super(detail ?? reason);
    this.reason = reason;
  }
}

/** Mutable state of one search. Strategies receive it and call its helpers. */
export class SearchContext {
  readonly problem: Problem;
  readonly runtime: WorldRuntime;
  readonly proposer: Proposer;
  readonly config: SearchConfig;
  readonly skills: SkillMemory | undefined;
  readonly rng: Rng;
  readonly goalText: string;
  readonly stats: SearchStats;
  readonly usage: ModelUsage = emptyUsage();
  readonly nodes = new Map<number, SearchNode>();
  /** Best cost seen per exact state key (transposition table). */
  readonly bestG = new Map<string, number>();
  readonly #sink: EventSink | undefined;
  readonly #signal: AbortSignal | undefined;
  readonly #started = now();
  #seq = 0;
  #nextId = 0;
  #forkMsTotal = 0;
  #engineStart: number;

  constructor(input: SearchInput) {
    this.problem = input.problem;
    this.runtime = input.runtime;
    this.proposer = input.proposer;
    this.config = { ...DEFAULT_SEARCH, ...input.config };
    this.skills = input.skills;
    this.rng = createRng(this.config.seed);
    this.goalText = this.runtime.domain.describeGoal(input.problem.instance);
    this.#sink = input.onEvent;
    this.#signal = input.signal;
    this.#engineStart = this.runtime.counters.ms;
    this.stats = {
      expansions: 0,
      proposerCalls: 0,
      proposals: 0,
      unparsable: 0,
      forks: 0,
      survivors: 0,
      pruned: emptyPruned(),
      skillLookups: 0,
      skillHits: 0,
      replayedSteps: 0,
      maxDepth: 0,
      wallMs: 0,
      engineMs: 0,
      forkMsMean: 0,
    };
  }

  emit(body: SearchEventBody): void {
    if (!this.#sink) return;
    this.#sink({
      ...body,
      seq: this.#seq++,
      at: Math.round((now() - this.#started) * 1000) / 1000,
    });
  }

  elapsedMs(): number {
    return now() - this.#started;
  }

  root(): SearchNode {
    const state = this.runtime.domain.build(this.problem.instance);
    const status = this.runtime.status(state);
    const node = this.#makeNode(null, null, state, exactKey(state), status, 0);
    this.bestG.set(node.key, 0);
    this.emit({
      type: "start",
      problemId: this.problem.id,
      domain: this.problem.domain,
      strategy: this.config.strategy,
      proposer: this.proposer.id,
      k: this.config.k,
      beamWidth: this.config.beamWidth,
      root: node.id,
      rootKey: node.key,
      status,
      ...(this.config.traceStates ? { state } : {}),
    });
    return node;
  }

  /** Throws StopSearch when any budget is spent. Call before each expansion. */
  checkBudget(): void {
    if (this.#signal?.aborted) throw new StopSearch("aborted");
    if (this.stats.proposerCalls >= this.config.maxExpansions)
      throw new StopSearch("max-expansions");
    if (this.stats.forks >= this.config.maxForks) throw new StopSearch("max-forks");
    if (this.elapsedMs() >= this.config.maxWallMs) throw new StopSearch("timeout");
    if (this.usage.costUsd >= this.config.maxCostUsd) throw new StopSearch("max-cost");
  }

  /** Path of moves from the root to `node`. */
  pathTo(node: SearchNode): ActionCall[] {
    const calls: ActionCall[] = [];
    for (let n: SearchNode | null = node; n?.call; n = n.parent) calls.push(n.call);
    return calls.reverse();
  }

  statesTo(node: SearchNode): WorldSnapshot[] {
    const states: WorldSnapshot[] = [];
    for (let n: SearchNode | null = node; n; n = n.parent) states.push(n.state);
    return states.reverse();
  }

  onPath(node: SearchNode, key: string): boolean {
    for (let n: SearchNode | null = node; n; n = n.parent) if (n.key === key) return true;
    return false;
  }

  /**
   * Try the skill graph from `node`. On a verified hit returns the full
   * solution (path to node + replayed skill moves).
   */
  trySkill(
    node: SearchNode,
  ): { plan: ActionCall[]; final: WorldSnapshot; status: WorldStatus } | null {
    if (!this.skills || !this.config.useSkills) return null;
    this.stats.skillLookups++;
    const hit = this.skills.solveFrom(this.runtime, node.state);
    if (!hit) return null;
    this.emit({
      type: "skill",
      node: node.id,
      hit: true,
      steps: hit.plan.length,
      verified: hit.verified,
      calls: hit.plan,
    });
    if (!hit.verified) return null;
    this.stats.skillHits++;
    this.stats.replayedSteps += hit.plan.length;
    return { plan: [...this.pathTo(node), ...hit.plan], final: hit.final, status: hit.status };
  }

  /**
   * Expand one node: ask the proposer for K moves (plus skill-graph hints),
   * evaluate them all in forks, and return the surviving children.
   * Rejections are remembered on the node so a retry can show them to the model.
   */
  async expand(node: SearchNode): Promise<SearchNode[]> {
    const children: SearchNode[] = [];
    const attempts = 1 + Math.max(0, this.config.retriesPerNode);
    let feedback: string | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.checkBudget();
      node.expansions++;
      this.stats.expansions++;
      this.emit({ type: "expand", node: node.id, depth: node.depth, attempt });

      const hints =
        this.skills && this.config.useSkills
          ? this.skills.hints(this.runtime, node.state)
          : { good: [], weak: [] };
      const weak = new Set(hints.weak.map(callId));
      const t0 = now();
      const proposal = await this.proposer.propose({
        domain: this.runtime.domain,
        goalText: this.goalText,
        state: node.state,
        depth: node.depth,
        path: this.pathTo(node),
        tried: node.tried,
        pathKeys: this.#pathKeys(node),
        rejected: node.rejected,
        k: this.config.k,
        hints: hints.good,
        runtime: this.runtime,
        rng: this.rng,
        ...(feedback ? { feedback } : {}),
        ...(this.#signal ? { signal: this.#signal } : {}),
      });
      feedback =
        proposal.calls.length === 0 && proposal.unparsable.length > 0
          ? `Your last answer could not be read (${proposal.unparsable[0]?.slice(0, 120) ?? "no moves"}). Reply with valid JSON in exactly the format asked.`
          : undefined;
      const proposeMs = now() - t0;
      if (proposal.usage.calls > 0) this.stats.proposerCalls += proposal.usage.calls;
      else this.stats.proposerCalls++;
      addUsage(this.usage, proposal.usage);
      this.stats.unparsable += proposal.unparsable.length;
      this.emit({
        type: "propose",
        node: node.id,
        calls: proposal.calls,
        hints: hints.good.length,
        unparsable: proposal.unparsable,
        usage: proposal.usage,
        ms: proposeMs,
        ...(proposal.note ? { note: proposal.note } : {}),
      });

      // Moves the proposer screened out are rejections too; record each once per node.
      if (attempt === 0) {
        for (const s of proposal.screened ?? []) {
          this.stats.pruned[s.reason.kind]++;
          node.rejected.push({ call: s.call, why: describeReason(s.reason) });
          this.emit({
            type: "prune",
            node: node.id,
            call: s.call,
            reason: s.reason,
            ms: 0,
            screened: true,
          });
        }
      }
      const known = new Set([...node.tried, ...node.rejected.map((r) => r.call)].map(callId));
      const calls = dedupeCalls([...hints.good, ...proposal.calls]).filter(
        (c) => !known.has(callId(c)),
      );
      this.stats.proposals += calls.length;
      const verdicts = this.runtime.expand(node.state, calls);

      verdicts.forEach((verdict, index) => {
        if (!verdict.ok) {
          this.#reject(node, verdict.call, verdict.reason, verdict.timing.totalMs);
          return;
        }
        this.stats.forks++;
        this.#forkMsTotal +=
          verdict.timing.forkMs + verdict.timing.effectMs + verdict.timing.readMs;
        // Moves the skill graph saw fail to lead anywhere are ranked lower.
        const rank = index + (weak.has(callId(verdict.call)) ? this.config.k : 0);
        const child = this.#admit(node, verdict, rank);
        if (child) children.push(child);
      });

      if (children.length > 0) break;
    }
    return children;
  }

  finish(
    solution: {
      plan: ActionCall[];
      final: WorldSnapshot;
      status: WorldStatus;
      source: SolutionSource;
    } | null,
    stop: StopReason,
    detail?: string,
  ): SearchResult {
    this.stats.wallMs = this.elapsedMs();
    this.stats.engineMs = this.runtime.counters.ms - this.#engineStart;
    this.stats.forkMsMean = this.stats.forks > 0 ? this.#forkMsTotal / this.stats.forks : 0;
    const domain = this.runtime.domain;
    let cost = 0;
    if (solution) {
      for (const call of solution.plan)
        cost += domain.actions.find((a) => a.name === call.action)?.cost ?? 1;
      this.emit({ type: "solved", node: -1, plan: solution.plan, cost, source: solution.source });
    }
    this.emit({ type: "stop", reason: stop, ...(detail ? { detail } : {}) });
    const rootState = domain.build(this.problem.instance);
    return {
      problemId: this.problem.id,
      solved: solution !== null,
      plan: solution?.plan ?? [],
      cost,
      source: solution?.source ?? null,
      stopReason: stop,
      ...(detail ? { stopDetail: detail } : {}),
      stats: this.stats,
      usage: this.usage,
      final: solution?.final ?? rootState,
      finalStatus: solution?.status ?? this.runtime.status(rootState),
    };
  }

  /**
   * Record a solved path into the skill graph (verified transitions only).
   * `via` is the search node where the searched part of the plan ended; its
   * ancestors' explored siblings are recorded as TRIED moves.
   */
  record(plan: ActionCall[], via?: SearchNode): void {
    if (!this.skills || !this.config.recordSkills) return;
    const root = this.runtime.domain.build(this.problem.instance);
    const replay = this.runtime.replay(root, plan, true);
    if (!replay.solved) return;
    const states = [root, ...replay.steps.map((s) => s.after as WorldSnapshot)];
    const alternatives: Alternative[] = [];
    if (via) {
      const ancestry: SearchNode[] = [];
      for (let n: SearchNode | null = via; n; n = n.parent) ancestry.unshift(n);
      const onPath = new Set(ancestry.map((n) => n.id));
      for (const other of this.nodes.values()) {
        if (!other.parent || !other.call || onPath.has(other.id)) continue;
        const index = ancestry.indexOf(other.parent);
        if (index >= 0) alternatives.push({ index, call: other.call, to: other.state });
      }
    }
    this.skills.recordPath(this.runtime.domain, states, plan, alternatives);
  }

  #pathKeys(node: SearchNode): Set<string> {
    const keys = new Set<string>();
    for (let n: SearchNode | null = node; n; n = n.parent) keys.add(n.key);
    return keys;
  }

  #reject(node: SearchNode, call: ActionCall, reason: PruneReason, ms: number): void {
    this.stats.pruned[reason.kind]++;
    node.rejected.push({ call, why: describeReason(reason) });
    this.emit({ type: "prune", node: node.id, call, reason, ms });
  }

  #admit(parent: SearchNode, verdict: Survivor, rank: number): SearchNode | null {
    if (this.onPath(parent, verdict.key)) {
      this.#reject(
        parent,
        verdict.call,
        {
          kind: "cycle",
          detail: `${formatCall(verdict.call)} returns to an earlier state on this path.`,
        },
        verdict.timing.totalMs,
      );
      return null;
    }
    const g = parent.g + verdict.cost;
    const best = this.bestG.get(verdict.key);
    if (best !== undefined && best <= g) {
      this.#reject(
        parent,
        verdict.call,
        {
          kind: "duplicate",
          detail: `${formatCall(verdict.call)} reaches a state already reached as cheaply.`,
        },
        verdict.timing.totalMs,
      );
      return null;
    }
    this.bestG.set(verdict.key, g);
    parent.tried.push(verdict.call);
    this.stats.survivors++;
    const child = this.#makeNode(parent, verdict.call, verdict.child, verdict.key, verdict, rank);
    child.g = g;
    this.stats.maxDepth = Math.max(this.stats.maxDepth, child.depth);
    this.emit({
      type: "child",
      node: parent.id,
      child: child.id,
      call: verdict.call,
      key: child.key,
      depth: child.depth,
      g: child.g,
      h: child.h,
      met: child.met,
      total: child.total,
      done: child.done,
      rank,
      forkMs: verdict.timing.forkMs,
      ms: verdict.timing.totalMs,
      ...(this.config.traceStates ? { state: child.state } : {}),
    });
    return child;
  }

  #makeNode(
    parent: SearchNode | null,
    call: ActionCall | null,
    state: WorldSnapshot,
    key: string,
    status: { met: number; total: number; h: number; done: boolean },
    rank: number,
  ): SearchNode {
    const node: SearchNode = {
      id: this.#nextId++,
      parent,
      call,
      state,
      key,
      depth: parent ? parent.depth + 1 : 0,
      g: 0,
      h: status.h,
      met: status.met,
      total: status.total,
      done: status.done,
      rank,
      tried: [],
      rejected: [],
      expansions: 0,
    };
    this.nodes.set(node.id, node);
    return node;
  }
}

/** Ordering score shared by strategies: heuristic first, then the proposer's preference, then cost. */
export function score(node: SearchNode, priorWeight: number): number {
  return node.h + priorWeight * node.rank + 0.001 * node.g;
}

export interface Solution {
  plan: ActionCall[];
  final: WorldSnapshot;
  status: WorldStatus;
  source: SolutionSource;
  /** Search node where the searched part ended (absent for pure skill replays). */
  node?: SearchNode;
}

/** Build a solution from a search node that satisfies the goal. */
export function solutionAt(ctx: SearchContext, node: SearchNode): Solution {
  return {
    plan: ctx.pathTo(node),
    final: node.state,
    status: { met: node.met, total: node.total, done: node.done, h: node.h },
    source: "search",
    node,
  };
}

/** Try the skill graph from a node; returns a solution on a verified hit. */
export function skillSolution(ctx: SearchContext, node: SearchNode): Solution | null {
  const hit = ctx.trySkill(node);
  if (!hit) return null;
  return { ...hit, source: node.parent === null ? "skill" : "mixed", node };
}

/** Run a strategy body with uniform stop handling and skill recording. */
export async function runStrategy(
  ctx: SearchContext,
  body: (ctx: SearchContext) => Promise<Solution | null>,
): Promise<SearchResult> {
  try {
    const solution = await body(ctx);
    if (solution) {
      if (solution.source !== "skill") ctx.record(solution.plan, solution.node);
      return ctx.finish(solution, "solved");
    }
    return ctx.finish(null, "exhausted");
  } catch (err) {
    if (err instanceof StopSearch) {
      return ctx.finish(null, err.reason, err.message === err.reason ? undefined : err.message);
    }
    if (err instanceof WasmTrapError) throw err;
    // Errors that are not the search's fault (daily quota gone, recording missing) propagate,
    // so callers can retry the problem later instead of counting a loss.
    if ((err as { fatal?: boolean } | null)?.fatal === true) throw err;
    const detail = err instanceof Error ? err.message : String(err);
    return ctx.finish(null, "error", detail);
  }
}
