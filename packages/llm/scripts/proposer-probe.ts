/**
 * Compare proposer models on the same problem: tokens per call and solve.
 *   pnpm tsx packages/llm/scripts/proposer-probe.ts <model> <effort|-> [level] [seed] [propose|rank] [beam] [strategy] [trace]
 */
import { blocks, formatStacks, stacksOf } from "@s2rl/domains";
import {
  createRng,
  formatCall,
  search,
  TraceRecorder,
  WorldRuntime,
  type Problem,
  type StrategyName,
} from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import {
  createChatClient,
  LlmProposer,
  loadDotEnv,
  RankProposer,
  type ReasoningEffort,
} from "../src/node.ts";

loadDotEnv("../../.env");
const model = process.argv[2] ?? "allam-2-7b";
const effortArg = process.argv[3] ?? "-";
const level = Number(process.argv[4] ?? 2);
const seed = Number(process.argv[5] ?? 11);
const mode = process.argv[6] ?? "propose";
const beam = Number(process.argv[7] ?? 2);
const strategy = (process.argv[8] ?? "beam") as StrategyName;
const showTrace = process.argv[9] === "trace";
const runtime = new WorldRuntime(loadEngine(), blocks);
const problem: Problem = {
  id: `probe-L${level}-s${seed}`,
  domain: "blocks",
  level,
  seed,
  instance: blocks.generate(createRng(seed), level),
};
const client = createChatClient({
  cassette: "../../.s2rl/cassettes/probe.jsonl",
  mode: "record",
  groq: { onWait: (w) => console.log(`  … wait ${(w.ms / 1000).toFixed(0)}s (${w.reason})`) },
});
const effort = effortArg !== "-" ? { reasoningEffort: effortArg as ReasoningEffort } : {};
const trace = new TraceRecorder();
const t0 = Date.now();
const r = await search({
  problem,
  runtime,
  proposer:
    mode === "rank"
      ? new RankProposer({ client, model, ...effort })
      : new LlmProposer({ client, model, ...effort, maxTokens: 1024 }),
  config: { strategy, k: 4, beamWidth: beam, maxExpansions: 40, useSkills: false },
  onEvent: trace.sink,
});
const perCall = r.usage.calls ? Math.round(r.usage.outputTokens / r.usage.calls) : 0;
console.log(
  `${mode} ${strategy} beam=${beam} ${model}@${effortArg} L${level}s${seed} solved=${r.solved} stop=${r.stopReason} plan=${r.plan.length} calls=${r.usage.calls} out/call=${perCall} in=${r.usage.inputTokens} out=${r.usage.outputTokens} $${r.usage.costUsd.toFixed(5)} unparsable=${r.stats.unparsable} pruned=${JSON.stringify(r.stats.pruned)} wall=${((Date.now() - t0) / 1000).toFixed(0)}s`,
);
console.log("plan:", r.plan.map((c) => formatCall(c)).join(" "));
if (showTrace) {
  console.log(
    `start ${formatStacks(problem.instance && (problem.instance as { start: string[][] }).start)} goal ${formatStacks((problem.instance as { goal: string[][] }).goal)}`,
  );
  const states = new Map<number, string>();
  for (const e of trace.events) {
    if (e.type === "child" && e.state)
      states.set(e.child, `${formatStacks(stacksOf(e.state, "ON"))} h=${e.h}`);
    if (e.type === "propose")
      console.log(
        `  node ${e.node}: proposed ${e.calls.map((c) => formatCall(c)).join(", ")}${e.unparsable.length ? ` | unparsable ${e.unparsable.length}` : ""}`,
      );
    if (e.type === "child")
      console.log(`    + ${formatCall(e.call)} -> #${e.child} d${e.depth} h=${e.h}`);
    if (e.type === "prune")
      console.log(
        `    - ${formatCall(e.call)}: ${e.reason.kind}${"ruleId" in e.reason ? ` ${e.reason.ruleId}` : ""}`,
      );
    if (e.type === "select")
      console.log(
        `  select depth ${e.depth}: ${e.beam.map((id) => `#${id} ${states.get(id) ?? ""}`).join(" | ")}`,
      );
  }
}
