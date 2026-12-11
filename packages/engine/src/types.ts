/**
 * Core vocabulary of SYSTEM2-RL. Read this file first.
 *
 *  - A **world** is a small property graph held in a Relate `:memory:` database.
 *  - A **domain** describes a kind of world: its actions, its rules (in Cypher)
 *    and its goal. Domains are data; the engine never hard-codes one.
 *  - An **action call** is one concrete move, e.g. `move(block: "C", to: "table")`.
 *  - A **fork** is a throwaway copy of a world where one action call is tried.
 *  - A call is **pruned** when a rule rejects it. The rule id and the rows that
 *    broke it travel with the verdict, so every rejection can be explained.
 */
import type { Params } from "@s2rl/relate";

/** Property values a world node or relationship may carry. */
export type PropValue = string | number | boolean | null | Array<string | number | boolean>;

/** One node. `key` is unique inside its world and is how rules refer to it. */
export interface NodeRecord {
  key: string;
  labels: string[];
  props: Record<string, PropValue>;
}

/** One directed relationship between two node keys. */
export interface RelRecord {
  type: string;
  from: string;
  to: string;
  props: Record<string, PropValue>;
}

/**
 * A full, serializable picture of a world. Snapshots are plain data: they can
 * be hashed, stored in a trace, sent to a worker, or loaded into a fresh fork.
 */
export interface WorldSnapshot {
  nodes: NodeRecord[];
  rels: RelRecord[];
}

/** One concrete action with its arguments, e.g. `{ action: "move", args: { block: "C", to: "table" } }`. */
export interface ActionCall {
  action: string;
  args: Record<string, string | number>;
}

export type ParamType = "key" | "string" | "int";

export interface ParamSpec {
  name: string;
  type: ParamType;
  /** For `key` params: the label the referenced node must carry (any label if omitted). */
  label?: string;
  /** One short sentence, shown to models and users. */
  doc: string;
}

export type RuleKind = "precondition" | "invariant" | "policy";

/**
 * A rule is a Cypher query that returns **zero rows when the rule holds**.
 * Every returned row is one violation and must have a `violation` column
 * (a short human sentence). Action arguments are bound as `$name` parameters.
 */
export interface RuleSpec {
  id: string;
  kind: RuleKind;
  /** The rule as a plain sentence. Models see this text; keep it in sync with the Cypher. */
  text: string;
  cypher: string;
}

export interface ActionSpec {
  name: string;
  summary: string;
  params: ParamSpec[];
  /** Checked in the parent world before any fork is made. */
  pre: RuleSpec[];
  /** Write statements that perform the action, run in order inside the fork. */
  effect: string[];
  /** Cost of one application (default 1). Plans are compared by total cost. */
  cost?: number;
  /**
   * Optional Cypher that returns one row per candidate grounding of this
   * action (columns named after the params). It must never miss a legal
   * move, but it may list extra ones: `WorldRuntime.legalCalls` filters the
   * candidates through every rule. Powers exhaustive search, the random
   * control and the "rank" proposer.
   */
  enumerate?: string;
}

export interface GoalSpec {
  /** Returns exactly one row with integer columns `met` and `total`; the goal holds when met = total. */
  cypher: string;
}

export interface HeuristicSpec {
  /** Returns one row with a numeric column `h`: an estimate of the remaining cost (lower is better, 0 at the goal). */
  cypher: string;
  /**
   * Optional fast path computing the same number from the snapshot in plain
   * code. When present the runtime uses it instead of the query; each domain
   * has a test proving both agree.
   */
  fn?: (world: WorldSnapshot) => number;
}

/**
 * What the action effects can change. When declared, forks read back only
 * these parts and patch the parent snapshot, instead of reading the whole
 * world (a large share of fork time). A per-domain test checks the patched
 * snapshot equals a full read.
 */
export interface MutableSpec {
  /** Relationship types effects may create or delete. */
  rels: string[];
  /** Node properties effects may change. */
  nodeProps?: string[];
}

/** A difficulty level of a domain's instance generator. */
export interface LevelSpec {
  level: number;
  label: string;
}

/**
 * Everything the engine needs to know about one kind of world.
 * `I` is the domain's own instance type (e.g. stacks of blocks).
 */
export interface DomainSpec<I = unknown> {
  id: string;
  title: string;
  /** One paragraph for docs and the UI. */
  summary: string;
  actions: ActionSpec[];
  /** Checked in every fork after the effects run. `policy` rules model business rules. */
  invariants: RuleSpec[];
  goal: GoalSpec;
  heuristic?: HeuristicSpec;
  /** Declare what effects can change to make forks cheaper (see MutableSpec). Omit to always read everything. */
  mutable?: MutableSpec;
  /**
   * Properties that only name things (like `name`). Rename-invariant skill
   * keys ignore them, so a solved problem also matches its renamed copies.
   * `key` is always ignored.
   */
  identityProps?: string[];
  /** Build the initial world (state plus goal facts) for an instance. */
  build(instance: I): WorldSnapshot;
  /** The goal as a plain sentence for prompts and the UI. */
  describeGoal(instance: I): string;
  /** Compact, deterministic text rendering of a world for prompts. */
  renderState(world: WorldSnapshot): string;
  /** Deterministic instance generator. Same rng seed and level give the same instance. */
  generate(rng: Rng, level: number): I;
  levels: LevelSpec[];
  /** Optional reference solver (classical algorithm) used to validate generated instances. */
  reference?(instance: I): ActionCall[] | null;
}

/** A frozen problem: a domain instance plus where it came from. */
export interface Problem<I = unknown> {
  id: string;
  domain: string;
  level: number;
  seed: number;
  instance: I;
  /** Length of the reference plan, when a reference solver exists. */
  referenceLength?: number;
}

/** Why a candidate action was rejected. Every variant is explainable on its own. */
export type PruneReason =
  | { kind: "unknown-action"; detail: string }
  | { kind: "bad-args"; detail: string }
  | {
      kind: "precondition" | "invariant" | "policy";
      ruleId: string;
      text: string;
      violations: string[];
    }
  | { kind: "cycle"; detail: string }
  | { kind: "duplicate"; detail: string }
  | { kind: "engine-error"; detail: string };

/** Time spent in each phase of evaluating one call, in milliseconds. */
export interface EvalTiming {
  checkMs: number;
  forkMs: number;
  effectMs: number;
  readMs: number;
  totalMs: number;
}

export interface Survivor {
  ok: true;
  call: ActionCall;
  child: WorldSnapshot;
  /** Exact state key: equal keys mean identical worlds (names included). */
  key: string;
  met: number;
  total: number;
  /** Heuristic estimate of remaining cost (lower is better). */
  h: number;
  done: boolean;
  cost: number;
  timing: EvalTiming;
}

export interface Rejection {
  ok: false;
  call: ActionCall;
  reason: PruneReason;
  timing: EvalTiming;
}

export type Verdict = Survivor | Rejection;

/** Deterministic random source (see rng.ts). */
export interface Rng {
  next(): number;
  int(maxExclusive: number): number;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: T[]): T[];
}

export type { Params };
