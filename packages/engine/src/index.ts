/**
 * @s2rl/engine: public API. See docs/architecture.md for the big picture.
 */
export * from "./types.ts";
export * from "./usage.ts";
export * from "./events.ts";
export { createRng, deriveSeed } from "./rng.ts";
export { sha256Hex, shortHash, stableStringify } from "./hash.ts";
export {
  LOAD_WORLD_CYPHER,
  assertValidSnapshot,
  cloneSnapshot,
  diffSnapshots,
  exactKey,
  loadSnapshot,
  nodesWithLabel,
  normalizeSnapshot,
  readSnapshot,
  relsOfType,
} from "./snapshot.ts";
export {
  callId,
  checkCallShape,
  dedupeCalls,
  describeReason,
  formatCall,
  parseCall,
  sameCall,
} from "./calls.ts";
export { canonicalize, liftCall, lowerCall, type CanonicalForm } from "./canonical.ts";
export {
  WorldRuntime,
  type ReplayResult,
  type ReplayStep,
  type RuntimeCounters,
  type RuntimeOptions,
  type WorldStatus,
} from "./runtime.ts";
export {
  ExhaustiveProposer,
  LegalRandomProposer,
  RandomProposer,
  ScriptedProposer,
  type Proposal,
  type ProposalRequest,
  type Proposer,
} from "./proposer.ts";
export {
  SkillMemory,
  type Alternative,
  type SkillHints,
  type SkillSolve,
  type SkillStats,
} from "./skills.ts";
export { judgePlan, type PlanVerdict } from "./plan.ts";
export {
  DEFAULT_SEARCH,
  SearchContext,
  search,
  type SearchConfig,
  type SearchInput,
  type SearchNode,
  type SearchResult,
  type SearchStats,
  type Solution,
  type StrategyName,
} from "./search/index.ts";
