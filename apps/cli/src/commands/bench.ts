/** `s2rl bench ...`: freeze, verify, run, report and publish benchmarks. */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  buildReport,
  costSvg,
  freezeSuite,
  getSetup,
  loadSuite,
  readManifest,
  readResults,
  reportMarkdown,
  runBenchmark,
  solveRateSvg,
  verifySuite,
  type RunRecord,
} from "@s2rl/bench";
import {
  createChatClient,
  modelProfile,
  PROVIDERS,
  providerKeys,
  type CassetteMode,
} from "@s2rl/llm/node";
import type { GraphEngine } from "@s2rl/relate";
import { TraceRecorder } from "@s2rl/engine";
import { compactTrace } from "./compact.ts";
import { color, ms, usd } from "../format.ts";
import { paths } from "../paths.ts";

/** Parse `blocks:3,4,5:5 hanoi:1,2:3` into suite parts. */
export function parseSuiteSpec(
  spec: string[],
): Array<{ domain: string; levels: number[]; perLevel: number }> {
  return spec.map((part) => {
    const [domain, levels, per] = part.split(":");
    if (!domain || !levels)
      throw new Error(`Bad suite part "${part}". Use domain:levels:perLevel, e.g. blocks:3,4,5:5`);
    return { domain, levels: levels.split(",").map(Number), perLevel: Number(per ?? 5) };
  });
}

export function freezeCommand(suite: string, parts: string[]): void {
  const manifest = freezeSuite(paths.suite(suite), { name: suite, domains: parseSuiteSpec(parts) });
  for (const f of manifest.files)
    console.log(
      `${f.file}: ${f.problems} problems, levels ${f.levels.join(",")}, sha256 ${f.sha256.slice(0, 16)}…`,
    );
  console.log(color.ok(`Suite ${suite} frozen in bench/suites/${suite}`));
}

export function verifyCommand(suite: string): boolean {
  const result = verifySuite(paths.suite(suite));
  if (result.ok) console.log(color.ok(`Suite ${suite}: every file matches its manifest hash.`));
  else for (const p of result.problems) console.log(color.bad(p));
  return result.ok;
}

export interface RunCommandOptions {
  suite: string;
  run: string;
  setups: string[];
  domains?: string[];
  levels?: number[];
  limit?: number;
  mode: CassetteMode;
}

export async function runCommand(engine: GraphEngine, o: RunCommandOptions): Promise<void> {
  const check = verifySuite(paths.suite(o.suite));
  if (!check.ok)
    throw new Error(`Suite ${o.suite} failed verification: ${check.problems.join("; ")}`);
  let problems = loadSuite(paths.suite(o.suite));
  if (o.domains) problems = problems.filter((p) => o.domains!.includes(p.domain));
  if (o.levels) problems = problems.filter((p) => o.levels!.includes(p.level));
  if (o.limit) {
    const perGroup = new Map<string, number>();
    problems = problems.filter((p) => {
      const key = `${p.domain}:${p.level}`;
      const n = perGroup.get(key) ?? 0;
      perGroup.set(key, n + 1);
      return n < o.limit!;
    });
  }
  const setups = o.setups.map(getSetup);
  const needsModel = setups.some((s) => s.model);
  const client = needsModel
    ? createChatClient({
        cassette: paths.cassette(o.suite),
        mode: o.mode,
        groq: {
          maxWaitMs: 20 * 60_000,
          onWait: (w) =>
            console.log(color.dim(`  waiting ${ms(w.ms)} for ${w.model} (${w.reason})`)),
        },
      })
    : undefined;
  const outDir = paths.run(o.run);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, "run.json"),
    JSON.stringify(
      {
        suite: o.suite,
        setups: o.setups,
        backend: engine.info.backend,
        mode: o.mode,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log(
    `${problems.length} problems x ${setups.length} setups, backend ${engine.info.backend}, cassette mode ${o.mode}`,
  );
  // Problems in flight per model: the model's per-key concurrency times its keys, capped at 6.
  const concurrency: Record<string, number> = { cpu: 4 };
  for (const s of setups) {
    if (!s.model) continue;
    const profile = modelProfile(s.model);
    const keys = Math.max(1, providerKeys(PROVIDERS[profile.provider], process.env).length);
    concurrency[s.model] = Math.min(
      6,
      Math.max(1, Math.floor((profile.limits.concurrency * keys) / 2)),
    );
  }
  const summary = await runBenchmark({
    run: o.run,
    outDir,
    problems,
    setups,
    engine,
    concurrency,
    ...(client ? { client } : {}),
    onStatus: (m) => console.log(color.dim(m)),
    onRecord: (r: RunRecord) =>
      console.log(
        `${r.solved ? color.ok("solved") : color.bad("failed")} ${r.setup} ${r.problemId}: ${r.planLength} moves, ${r.usage.calls} calls, ${usd(r.usage.costUsd)}, ${ms(r.wallMs)}${r.solved ? "" : color.dim(` (${(r.failure ?? r.stopReason).slice(0, 120)})`)}`,
      ),
  });
  console.log(
    color.bold(
      `completed ${summary.completed}, skipped ${summary.skipped} already done, failed ${summary.failed.length}, paused ${summary.paused.length}`,
    ),
  );
  for (const p of summary.paused) console.log(color.warn(`paused ${p.setup}: ${p.reason}`));
  for (const f of summary.failed.slice(0, 10))
    console.log(color.bad(`error ${f.setup} ${f.problemId}: ${f.error}`));
}

export function reportCommand(run: string, setupOrder?: string[]): string {
  const outDir = paths.run(run);
  const records = readResults(outDir);
  if (records.length === 0) throw new Error(`No results in bench/runs/${run}`);
  const report = buildReport(run, records, setupOrder);
  writeFileSync(
    join(outDir, "report.json"),
    JSON.stringify(report, (_k, v) => (v === Number.POSITIVE_INFINITY ? null : v), 2),
  );
  const md = reportMarkdown(report);
  writeFileSync(join(outDir, "report.md"), md);
  mkdirSync(join(outDir, "charts"), { recursive: true });
  for (const domain of report.domains) {
    writeFileSync(join(outDir, "charts", `${domain}-solve-rate.svg`), solveRateSvg(report, domain));
    writeFileSync(join(outDir, "charts", `${domain}-cost.svg`), costSvg(report, domain));
  }
  console.log(md);
  console.log(color.dim(`Wrote bench/runs/${run}/report.md, report.json and charts/*.svg`));
  return md;
}

/** Setups whose traces are not published (no model, large, and their outcomes are in the table). */
const UNPUBLISHED_TRACES = new Set([
  "random-legal",
  "heuristic",
  "ctrl-heuristic",
  "ctrl-random",
  "ctrl-goal",
]);

/** Tasks shown in the README and the demo video keep every world snapshot. */
const SHOWCASE = new Set([
  "blocks-L6-03.jsonl",
  "blocks-L6-05.jsonl",
  "desk-L4-05.jsonl",
  "desk-L3-03.jsonl",
]);

/**
 * Copy a run into the web app's static data folder: results, report, the
 * suite, and compact traces of every model setup.
 */
export function publishCommand(run: string, setupOrder?: string[]): void {
  const src = paths.run(run);
  reportCommand(run, setupOrder);
  const meta = JSON.parse(readFileSync(join(src, "run.json"), "utf8")) as { suite: string };
  const dest = join(paths.webData, "runs", run);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const file of ["results.jsonl", "report.json", "run.json"])
    cpSync(join(src, file), join(dest, file));
  let traces = 0;
  let bytes = 0;
  const traceRoot = join(src, "traces");
  if (existsSync(traceRoot)) {
    for (const setup of readdirSync(traceRoot)) {
      if (UNPUBLISHED_TRACES.has(setup)) continue;
      if (setupOrder && !setupOrder.includes(setup)) continue;
      mkdirSync(join(dest, "traces", setup), { recursive: true });
      for (const file of readdirSync(join(traceRoot, setup))) {
        const events = TraceRecorder.fromJsonl(readFileSync(join(traceRoot, setup, file), "utf8"));
        const kept = SHOWCASE.has(file) ? events : compactTrace(events);
        const text = `${kept.map((e) => JSON.stringify(e)).join("\n")}\n`;
        writeFileSync(join(dest, "traces", setup, file), text);
        traces++;
        bytes += text.length;
      }
    }
  }
  // Results of unpublished setups keep their outcome but lose the trace link.
  const results = readFileSync(join(src, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as { setup: string; trace: string | null })
    .filter((r) => !setupOrder || setupOrder.includes(r.setup))
    .map((r) => (UNPUBLISHED_TRACES.has(r.setup) ? { ...r, trace: null } : r));
  writeFileSync(
    join(dest, "results.jsonl"),
    `${results.map((r) => JSON.stringify(r)).join("\n")}\n`,
  );
  const suiteDest = join(paths.webData, "suites", meta.suite);
  mkdirSync(suiteDest, { recursive: true });
  const manifest = readManifest(paths.suite(meta.suite));
  cpSync(join(paths.suite(meta.suite), "manifest.json"), join(suiteDest, "manifest.json"));
  for (const f of manifest.files)
    cpSync(join(paths.suite(meta.suite), f.file), join(suiteDest, f.file));
  const indexPath = join(paths.webData, "index.json");
  const index = existsSync(indexPath)
    ? (JSON.parse(readFileSync(indexPath, "utf8")) as { runs: string[] })
    : { runs: [] };
  if (!index.runs.includes(run)) index.runs.push(run);
  writeFileSync(indexPath, JSON.stringify(index, null, 2));
  console.log(
    color.ok(
      `Published ${run}: ${results.length} results, ${traces} traces (${(bytes / 1e6).toFixed(1)} MB) to apps/web/public/data/runs/${run}`,
    ),
  );
}
