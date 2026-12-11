/**
 * Benchmark setups. Each setup is one way of solving a problem:
 *
 *  - `solo`:   a model writes the whole plan in one answer; Relate judges it.
 *  - `retry`:  like solo, but the model is told which move broke which rule
 *              and may answer again (a stronger, fairer baseline).
 *  - `search`: lookahead search; a proposer suggests moves and Relate prunes
 *              and scores them in forks.
 *
 * Controls (`random-legal`, `heuristic`) use no model at all and show what
 * search plus Relate achieve on their own.
 */
import { ROLE_DEFAULTS, type ReasoningEffort } from "@s2rl/llm";
import type { SearchConfig } from "@s2rl/engine";

export type SetupKind = "solo" | "retry" | "search";
export type ProposerKind = "llm" | "rank" | "frontier" | "random" | "random-legal" | "exhaustive";

export interface SetupSpec {
  id: string;
  label: string;
  kind: SetupKind;
  model?: string;
  effort?: ReasoningEffort;
  maxTokens?: number;
  retries?: number;
  proposer?: ProposerKind;
  search?: Partial<SearchConfig>;
  /** `shared`: one skill graph across the run (later problems can reuse earlier ones). */
  skills?: "off" | "shared";
  /** `goal`: ignore the domain heuristic; the search and the model see only goal facts. */
  heuristic?: "domain" | "goal";
}

const SEARCH_DEFAULTS: Partial<SearchConfig> = {
  strategy: "beam",
  k: 4,
  beamWidth: 2,
  maxExpansions: 40,
  maxForks: 4000,
  maxCostUsd: 0.25,
  // No wall-clock limit in benchmarks: free-tier rate-limit waits would turn into fake timeouts.
  // The budget is model calls (maxExpansions) and forks.
  maxWallMs: 24 * 3_600_000,
  retriesPerNode: 1,
};

/** The small-model ladder gets more model calls: small calls, free endpoints, no daily cap seen. */
const LADDER_SEARCH: Partial<SearchConfig> = { ...SEARCH_DEFAULTS, maxExpansions: 60 };

export const SETUPS: Record<string, SetupSpec> = {
  // ---- The small-model ladder (arms 1, 3 and 4) ----
  "slm-solo": {
    id: "slm-solo",
    label: "Nemotron Bolt E4B, alone (thinking on)",
    kind: "solo",
    model: ROLE_DEFAULTS.slm,
    effort: "default",
    maxTokens: 8192,
  },
  "slm-solo-fast": {
    id: "slm-solo-fast",
    label: "Nemotron Bolt E4B, alone (thinking off)",
    kind: "solo",
    model: ROLE_DEFAULTS.slm,
    effort: "none",
    maxTokens: 2048,
  },
  "slm-search": {
    id: "slm-search",
    label: "Nemotron Bolt E4B + Relate lookahead",
    kind: "search",
    model: ROLE_DEFAULTS.slm,
    effort: "none",
    maxTokens: 512,
    proposer: "llm",
    search: LADDER_SEARCH,
    skills: "off",
  },
  "slm-search-skills": {
    id: "slm-search-skills",
    label: "Nemotron Bolt E4B + Relate lookahead + skill graph",
    kind: "search",
    model: ROLE_DEFAULTS.slm,
    effort: "none",
    maxTokens: 512,
    proposer: "llm",
    search: LADDER_SEARCH,
    skills: "shared",
  },
  "slm-frontier": {
    id: "slm-frontier",
    label: "Nemotron Bolt E4B + Relate one-step frontier",
    kind: "search",
    model: ROLE_DEFAULTS.slm,
    effort: "none",
    maxTokens: 256,
    proposer: "frontier",
    search: LADDER_SEARCH,
    skills: "off",
  },
  "slm-frontier-skills": {
    id: "slm-frontier-skills",
    label: "Nemotron Bolt E4B + Relate frontier + skill graph",
    kind: "search",
    model: ROLE_DEFAULTS.slm,
    effort: "none",
    maxTokens: 256,
    proposer: "frontier",
    search: LADDER_SEARCH,
    skills: "shared",
  },
  "moe-frontier": {
    id: "moe-frontier",
    label: "Nemotron Lightning 30B-A3B + Relate one-step frontier",
    kind: "search",
    model: ROLE_DEFAULTS.moe,
    effort: "none",
    maxTokens: 256,
    proposer: "frontier",
    search: LADDER_SEARCH,
    skills: "off",
  },
  "slm2-frontier": {
    id: "slm2-frontier",
    label: "ALLaM-2-7B + Relate one-step frontier",
    kind: "search",
    model: ROLE_DEFAULTS.slm2,
    maxTokens: 128,
    proposer: "frontier",
    search: LADDER_SEARCH,
    skills: "off",
  },
  "slm-rank": {
    id: "slm-rank",
    label: "Nemotron Bolt E4B ranks Relate's legal moves",
    kind: "search",
    model: ROLE_DEFAULTS.slm,
    effort: "none",
    maxTokens: 256,
    proposer: "rank",
    search: LADDER_SEARCH,
    skills: "off",
  },
  "moe-solo": {
    id: "moe-solo",
    label: "Nemotron Lightning 30B-A3B, alone (thinking on)",
    kind: "solo",
    model: ROLE_DEFAULTS.moe,
    effort: "default",
    maxTokens: 8192,
  },
  "moe-search": {
    id: "moe-search",
    label: "Nemotron Lightning 30B-A3B + Relate lookahead",
    kind: "search",
    model: ROLE_DEFAULTS.moe,
    effort: "none",
    maxTokens: 512,
    proposer: "llm",
    search: LADDER_SEARCH,
    skills: "off",
  },
  "slm2-solo": {
    id: "slm2-solo",
    label: "ALLaM-2-7B, alone",
    kind: "solo",
    model: ROLE_DEFAULTS.slm2,
    maxTokens: 1024,
  },
  "slm2-search": {
    id: "slm2-search",
    label: "ALLaM-2-7B + Relate lookahead",
    kind: "search",
    model: ROLE_DEFAULTS.slm2,
    maxTokens: 256,
    proposer: "llm",
    search: LADDER_SEARCH,
    skills: "off",
  },
  // ---- No-model controls with the ladder's budget (60 calls) and pure heuristic ranking ----
  "ctrl-heuristic": {
    id: "ctrl-heuristic",
    label: "No model: every legal move, best by heuristic",
    kind: "search",
    proposer: "exhaustive",
    search: { ...LADDER_SEARCH, k: 999, priorWeight: 0 },
    skills: "off",
  },
  "ctrl-random": {
    id: "ctrl-random",
    label: "No model: 4 random legal moves per step",
    kind: "search",
    proposer: "random-legal",
    search: { ...LADDER_SEARCH, priorWeight: 0 },
    skills: "off",
  },
  // ---- Without the domain heuristic: rules and goal only ----
  "slm-frontier-goal": {
    id: "slm-frontier-goal",
    label: "Nemotron Bolt E4B + Relate frontier, goal facts only",
    kind: "search",
    model: ROLE_DEFAULTS.slm,
    effort: "none",
    maxTokens: 256,
    proposer: "frontier",
    search: LADDER_SEARCH,
    skills: "off",
    heuristic: "goal",
  },
  "ctrl-goal": {
    id: "ctrl-goal",
    label: "No model: every legal move, best by goal facts only",
    kind: "search",
    proposer: "exhaustive",
    search: { ...LADDER_SEARCH, k: 999, priorWeight: 0 },
    skills: "off",
    heuristic: "goal",
  },
  // ---- Earlier setups (pilot) ----
  "big-solo": {
    id: "big-solo",
    label: "Qwen3.8-27B thinking (high), alone",
    kind: "solo",
    model: ROLE_DEFAULTS.big,
    effort: "high",
    maxTokens: 16_384,
  },
  "big-solo-default": {
    id: "big-solo-default",
    label: "Qwen3.8-27B thinking (default effort), alone",
    kind: "solo",
    model: ROLE_DEFAULTS.big,
    effort: "default",
    maxTokens: 16_384,
  },
  "big-retry": {
    id: "big-retry",
    label: "Qwen3.8-27B thinking (high), alone + 2 feedback rounds",
    kind: "retry",
    model: ROLE_DEFAULTS.big,
    effort: "high",
    maxTokens: 16_384,
    retries: 2,
  },
  "mid-solo": {
    id: "mid-solo",
    label: "gpt-oss-120b, alone",
    kind: "solo",
    model: "openai/gpt-oss-120b",
    effort: "medium",
    maxTokens: 16_384,
  },
  "mid-search": {
    id: "mid-search",
    label: "gpt-oss-120b + Relate lookahead",
    kind: "search",
    model: "openai/gpt-oss-120b",
    effort: "low",
    maxTokens: 1536,
    proposer: "llm",
    search: SEARCH_DEFAULTS,
    skills: "off",
  },
  "small-solo": {
    id: "small-solo",
    label: "gpt-oss-20b, alone",
    kind: "solo",
    model: ROLE_DEFAULTS.small,
    effort: "medium",
    maxTokens: 16_384,
  },
  "small-search": {
    id: "small-search",
    label: "gpt-oss-20b + Relate lookahead",
    kind: "search",
    model: ROLE_DEFAULTS.small,
    effort: "low",
    maxTokens: 1536,
    proposer: "llm",
    search: SEARCH_DEFAULTS,
    skills: "off",
  },
  "small-rank": {
    id: "small-rank",
    label: "gpt-oss-20b ranks Relate's legal moves",
    kind: "search",
    model: ROLE_DEFAULTS.small,
    effort: "low",
    maxTokens: 1536,
    proposer: "rank",
    search: SEARCH_DEFAULTS,
    skills: "off",
  },
  "small-search-skills": {
    id: "small-search-skills",
    label: "gpt-oss-20b + Relate lookahead + shared skill graph",
    kind: "search",
    model: ROLE_DEFAULTS.small,
    effort: "low",
    maxTokens: 1536,
    proposer: "llm",
    search: SEARCH_DEFAULTS,
    skills: "shared",
  },
  "big-search": {
    id: "big-search",
    label: "Qwen3.8-27B instruct + Relate lookahead",
    kind: "search",
    model: ROLE_DEFAULTS.big,
    effort: "none",
    maxTokens: 512,
    proposer: "llm",
    search: SEARCH_DEFAULTS,
    skills: "off",
  },
  "random-legal": {
    id: "random-legal",
    label: "No model: random legal moves + Relate lookahead",
    kind: "search",
    proposer: "random-legal",
    search: SEARCH_DEFAULTS,
    skills: "off",
  },
  heuristic: {
    id: "heuristic",
    label: "No model: every legal move, heuristic beam",
    kind: "search",
    proposer: "exhaustive",
    search: { ...SEARCH_DEFAULTS, k: 999 },
    skills: "off",
  },
};

export function getSetup(id: string): SetupSpec {
  const setup = SETUPS[id];
  if (!setup) throw new Error(`Unknown setup "${id}". Known: ${Object.keys(SETUPS).join(", ")}`);
  return setup;
}

/** Setups that share a model share its rate limits; they run one at a time. */
export function bucketOf(setup: SetupSpec): string {
  return setup.model ?? "cpu";
}
