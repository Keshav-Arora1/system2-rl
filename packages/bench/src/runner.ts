/**
 * Resumable benchmark runner.
 *
 * Results append to `<out>/results.jsonl`, one line per (setup, problem).
 * A rerun skips pairs that are already there, so a run interrupted by a
 * daily quota simply continues tomorrow. Setups that use different models
 * run in parallel (separate rate-limit buckets); setups sharing a model run
 * one after another. Search traces go to `<out>/traces/<setup>/<problem>.jsonl`.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getDomain } from "@s2rl/domains";
import {
  ExhaustiveProposer,
  LegalRandomProposer,
  RandomProposer,
  search,
  SkillMemory,
  TraceRecorder,
  WorldRuntime,
  type ModelUsage,
  type Problem,
  type Proposer,
  type SearchStats,
} from "@s2rl/engine";
import {
  CassetteMissError,
  FrontierProposer,
  LlmProposer,
  planWithModel,
  QuotaExhaustedError,
  RankProposer,
  withScope,
  type ChatClient,
} from "@s2rl/llm";
import type { GraphEngine } from "@s2rl/relate";
import { bucketOf, type SetupSpec } from "./setups.ts";

export interface RunRecord {
  run: string;
  setup: string;
  setupLabel: string;
  problemId: string;
  domain: string;
  level: number;
  solved: boolean;
  /** Every move legal (search plans always are). */
  valid: boolean;
  planLength: number;
  referenceLength: number | null;
  usage: ModelUsage;
  stopReason: string;
  failure: string | null;
  failureRule: string | null;
  attempts: number;
  stats: SearchStats | null;
  source: string | null;
  model: string | null;
  effort: string | null;
  backend: string;
  wallMs: number;
  finishedAt: string;
  trace: string | null;
  plan: Array<{ action: string; args: Record<string, string | number> }>;
}

export interface RunOptions {
  run: string;
  outDir: string;
  problems: Problem[];
  setups: SetupSpec[];
  engine: GraphEngine;
  /** Needed for setups that call a model. */
  client?: ChatClient;
  /** Trial index, recorded in the cassette key (default 0). */
  sample?: number;
  /** Problems run at once per rate-limit bucket (model id or "cpu"); default 1. */
  concurrency?: Record<string, number>;
  signal?: AbortSignal;
  onRecord?: (record: RunRecord) => void;
  onStatus?: (message: string) => void;
}

export interface RunSummary {
  completed: number;
  skipped: number;
  paused: Array<{ setup: string; reason: string }>;
  failed: Array<{ setup: string; problemId: string; error: string }>;
}

export function readResults(outDir: string): RunRecord[] {
  const path = join(outDir, "results.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as RunRecord);
}

function proposerFor(setup: SetupSpec, client: ChatClient | undefined, sample: number): Proposer {
  switch (setup.proposer) {
    case "random":
      return new RandomProposer();
    case "random-legal":
      return new LegalRandomProposer();
    case "exhaustive":
      return new ExhaustiveProposer();
    case "rank":
    case "frontier":
    case "llm": {
      if (!client || !setup.model) throw new Error(`Setup ${setup.id} needs a model client.`);
      const common = {
        client,
        model: setup.model,
        ...(setup.effort ? { reasoningEffort: setup.effort } : {}),
        ...(setup.maxTokens ? { maxTokens: setup.maxTokens } : {}),
        sample,
      };
      if (setup.proposer === "frontier") return new FrontierProposer(common);
      return setup.proposer === "rank" ? new RankProposer(common) : new LlmProposer(common);
    }
    default:
      throw new Error(`Setup ${setup.id} has no proposer.`);
  }
}

async function runOne(
  setup: SetupSpec,
  problem: Problem,
  options: RunOptions,
  runtimes: Map<string, WorldRuntime>,
  skills: SkillMemory | undefined,
): Promise<RunRecord> {
  const mode = setup.heuristic ?? "domain";
  const runtimeKey = `${problem.domain}:${mode}`;
  let runtime = runtimes.get(runtimeKey);
  if (!runtime) {
    runtime = new WorldRuntime(options.engine, getDomain(problem.domain), {
      useHeuristic: mode === "domain",
    });
    runtimes.set(runtimeKey, runtime);
  }
  const sample = options.sample ?? 0;
  // Each task's requests are recorded under its own id: a suite can hold two identical tasks
  // (Hanoi has few distinct instances), and they must not share one recorded answer.
  const client = options.client ? withScope(options.client, problem.id) : undefined;
  const started = Date.now();
  const base = {
    run: options.run,
    setup: setup.id,
    setupLabel: setup.label,
    problemId: problem.id,
    domain: problem.domain,
    level: problem.level,
    referenceLength: problem.referenceLength ?? null,
    model: setup.model ?? null,
    effort: setup.effort ?? null,
    backend: options.engine.info.backend,
  };

  if (setup.kind === "solo" || setup.kind === "retry") {
    if (!client || !setup.model) throw new Error(`Setup ${setup.id} needs a model client.`);
    const r = await planWithModel(
      {
        client,
        model: setup.model,
        ...(setup.effort ? { reasoningEffort: setup.effort } : {}),
        ...(setup.maxTokens ? { maxTokens: setup.maxTokens } : {}),
        retries: setup.kind === "retry" ? (setup.retries ?? 2) : 0,
        sample,
      },
      runtime,
      problem,
      options.signal,
    );
    return {
      ...base,
      solved: r.solved,
      valid: r.verdict.valid,
      planLength: r.plan.length,
      usage: r.usage,
      stopReason: r.solved ? "solved" : "plan-failed",
      failure: r.verdict.failure,
      failureRule: r.verdict.failureRule,
      attempts: r.attempts.length,
      stats: null,
      source: null,
      wallMs: Date.now() - started,
      finishedAt: new Date().toISOString(),
      trace: null,
      plan: r.plan,
    };
  }

  const trace = new TraceRecorder();
  const result = await search({
    problem,
    runtime,
    proposer: proposerFor(setup, client, sample),
    config: { ...setup.search, useSkills: !!skills, recordSkills: !!skills, seed: problem.seed },
    ...(skills ? { skills } : {}),
    onEvent: trace.sink,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const tracePath = join("traces", setup.id, `${problem.id}.jsonl`);
  mkdirSync(join(options.outDir, "traces", setup.id), { recursive: true });
  writeFileSync(join(options.outDir, tracePath), trace.toJsonl());
  return {
    ...base,
    solved: result.solved,
    valid: true,
    planLength: result.plan.length,
    usage: result.usage,
    stopReason: result.stopReason,
    failure: result.solved ? null : (result.stopDetail ?? result.stopReason),
    failureRule: null,
    attempts: 1,
    stats: result.stats,
    source: result.source,
    wallMs: Date.now() - started,
    finishedAt: new Date().toISOString(),
    trace: tracePath,
    plan: result.plan,
  };
}

export async function runBenchmark(options: RunOptions): Promise<RunSummary> {
  mkdirSync(options.outDir, { recursive: true });
  const resultsPath = join(options.outDir, "results.jsonl");
  const done = new Set(readResults(options.outDir).map((r) => `${r.setup}\u0000${r.problemId}`));
  const summary: RunSummary = { completed: 0, skipped: 0, paused: [], failed: [] };

  const buckets = new Map<string, SetupSpec[]>();
  for (const setup of options.setups) {
    const key = bucketOf(setup);
    buckets.set(key, [...(buckets.get(key) ?? []), setup]);
  }

  await Promise.all(
    [...buckets.entries()].map(async ([bucket, setups]) => {
      // One runtime per worker lane: a WorldRuntime's database pool is not shared across lanes.
      const lanes = Math.max(1, options.concurrency?.[bucket] ?? 1);
      for (const setup of setups) {
        const skills =
          setup.skills === "shared" ? new SkillMemory(options.engine.openMemory()) : undefined;
        // A shared skill graph grows problem by problem, so its order matters: one lane.
        const width = skills ? 1 : lanes;
        const queue = options.problems.filter((p) => {
          if (!done.has(`${setup.id}\u0000${p.id}`)) return true;
          summary.skipped++;
          return false;
        });
        let paused = false;
        await Promise.all(
          Array.from({ length: Math.min(width, Math.max(1, queue.length)) }, async () => {
            const runtimes = new Map<string, WorldRuntime>();
            for (;;) {
              if (options.signal?.aborted || paused) return;
              const problem = queue.shift();
              if (!problem) return;
              options.onStatus?.(`[${bucket}] ${setup.id} ${problem.id}`);
              try {
                const record = await runOne(setup, problem, options, runtimes, skills);
                appendFileSync(resultsPath, `${JSON.stringify(record)}\n`);
                summary.completed++;
                options.onRecord?.(record);
              } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                if (err instanceof QuotaExhaustedError) {
                  if (!paused)
                    summary.paused.push({ setup: setup.id, reason: message.slice(0, 240) });
                  paused = true;
                  options.onStatus?.(
                    `[${bucket}] paused ${setup.id}: quota reached; rerun later to continue`,
                  );
                  return;
                }
                if (err instanceof CassetteMissError) {
                  summary.failed.push({
                    setup: setup.id,
                    problemId: problem.id,
                    error: "not in the cassette",
                  });
                  continue;
                }
                summary.failed.push({
                  setup: setup.id,
                  problemId: problem.id,
                  error: message.slice(0, 300),
                });
              }
            }
          }),
        );
        if (skills) {
          writeFileSync(
            join(options.outDir, `skills-${setup.id}.json`),
            JSON.stringify(skills.exportSnapshot()),
          );
        }
      }
    }),
  );
  return summary;
}
