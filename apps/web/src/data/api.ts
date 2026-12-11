/**
 * Static data published by `pnpm s2rl bench publish --run <name>`:
 *   data/index.json                       { runs: string[] }
 *   data/runs/<run>/run.json              { suite, setups, ... }
 *   data/runs/<run>/results.jsonl         one record per (setup, problem)
 *   data/runs/<run>/report.json           aggregated report
 *   data/runs/<run>/traces/<setup>/<problem>.jsonl
 *   data/suites/<suite>/<domain>.jsonl    frozen problems
 */
import type { Problem, SearchEvent } from "@s2rl/engine";
import { parseJsonl } from "./trace.ts";

export interface RunRecord {
  setup: string;
  setupLabel: string;
  problemId: string;
  domain: string;
  level: number;
  solved: boolean;
  planLength: number;
  referenceLength: number | null;
  usage: {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    cacheHits: number;
  };
  stopReason: string;
  failure: string | null;
  failureRule: string | null;
  source: string | null;
  stats: {
    forks: number;
    forkMsMean: number;
    pruned: Record<string, number>;
    skillHits: number;
  } | null;
  trace: string | null;
  plan: Array<{ action: string; args: Record<string, string | number> }>;
  model: string | null;
  wallMs: number;
}

export interface ReportCell {
  setup: string;
  label: string;
  domain: string;
  level: number | "all";
  n: number;
  solved: number;
  rate: number;
  ciLow: number;
  ciHigh: number;
  meanCost: number;
  costPerSolve: number | null;
  meanCalls: number;
  meanOutputTokens: number;
  meanInputTokens: number;
  meanPlan: number;
  meanReference: number | null;
  meanForks: number | null;
  skillSolves: number;
}

export interface Report {
  run: string;
  generatedAt: string;
  records: number;
  setups: Array<{ id: string; label: string }>;
  domains: string[];
  cells: ReportCell[];
  totals: ReportCell[];
}

const base = `${import.meta.env.BASE_URL}data`;

async function getText(path: string): Promise<string> {
  const res = await fetch(`${base}/${path}`);
  if (!res.ok) throw new Error(`Could not load ${path} (${res.status}).`);
  return res.text();
}

export async function listRuns(): Promise<string[]> {
  try {
    const index = JSON.parse(await getText("index.json")) as { runs: string[] };
    return index.runs;
  } catch {
    return [];
  }
}

export async function loadRun(
  run: string,
): Promise<{ suite: string; records: RunRecord[]; report: Report }> {
  const [meta, results, report] = await Promise.all([
    getText(`runs/${run}/run.json`).then((t) => JSON.parse(t) as { suite: string }),
    getText(`runs/${run}/results.jsonl`).then((t) => parseJsonl<RunRecord>(t)),
    getText(`runs/${run}/report.json`).then((t) => JSON.parse(t) as Report),
  ]);
  return { suite: meta.suite, records: results, report };
}

export async function loadTrace(run: string, path: string): Promise<SearchEvent[]> {
  return parseJsonl<SearchEvent>(await getText(`runs/${run}/${path}`));
}

const suiteCache = new Map<string, Promise<Problem[]>>();

export function loadProblems(suite: string, domain: string): Promise<Problem[]> {
  const key = `${suite}/${domain}`;
  let hit = suiteCache.get(key);
  if (!hit) {
    hit = getText(`suites/${suite}/${domain}.jsonl`).then((t) => parseJsonl<Problem>(t));
    suiteCache.set(key, hit);
  }
  return hit;
}
