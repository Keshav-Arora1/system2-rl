/**
 * Live smoke test: one Blocks World problem, three setups, real Groq calls.
 *   pnpm tsx packages/llm/scripts/live-smoke.ts [level] [seed]
 * Responses are recorded in .s2rl/cassettes/smoke.jsonl, so a rerun is free.
 */
import { blocks, formatStacks, stacksOf } from "@s2rl/domains";
import {
  createRng,
  formatCall,
  search,
  TraceRecorder,
  WorldRuntime,
  type Problem,
} from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import {
  createChatClient,
  LlmProposer,
  loadDotEnv,
  planWithModel,
  ROLE_DEFAULTS,
} from "../src/node.ts";

loadDotEnv("../../.env");
const level = Number(process.argv[2] ?? 2);
const seed = Number(process.argv[3] ?? 11);
const engine = loadEngine();
const runtime = new WorldRuntime(engine, blocks);
const instance = blocks.generate(createRng(seed), level);
const problem: Problem = {
  id: `smoke-L${level}-s${seed}`,
  domain: "blocks",
  level,
  seed,
  instance,
};
const client = createChatClient({
  cassette: "../../.s2rl/cassettes/smoke.jsonl",
  mode: "record",
  groq: {
    onWait: (w) =>
      console.log(`  … waiting ${(w.ms / 1000).toFixed(1)}s (${w.model}: ${w.reason})`),
  },
});
console.log(`backend=${engine.info.backend} problem=${problem.id}`);
console.log(`start: ${formatStacks(instance.start)}\ngoal:  ${formatStacks(instance.goal)}`);

const t0 = Date.now();
const trace = new TraceRecorder();
const lookahead = await search({
  problem,
  runtime,
  proposer: new LlmProposer({ client, model: ROLE_DEFAULTS.small, reasoningEffort: "low" }),
  config: { k: 4, beamWidth: 2, maxExpansions: 30, useSkills: false },
  onEvent: trace.sink,
});
console.log(
  `\n[small + Relate] solved=${lookahead.solved} stop=${lookahead.stopReason}${lookahead.stopDetail ? ` (${lookahead.stopDetail})` : ""} plan=${lookahead.plan.length} ` +
    `calls=${lookahead.usage.calls} in=${lookahead.usage.inputTokens} out=${lookahead.usage.outputTokens} $${lookahead.usage.costUsd.toFixed(5)} ` +
    `forks=${lookahead.stats.forks} pruned=${JSON.stringify(lookahead.stats.pruned)} unparsable=${lookahead.stats.unparsable} wall=${((Date.now() - t0) / 1000).toFixed(1)}s`,
);
console.log("  plan:", lookahead.plan.map((c) => formatCall(c)).join(" "));
const firstPrune = trace.events.find((e) => e.type === "prune");
if (firstPrune && firstPrune.type === "prune")
  console.log("  first prune:", formatCall(firstPrune.call), JSON.stringify(firstPrune.reason));

for (const [label, model, effort] of [
  ["small alone", ROLE_DEFAULTS.small, "medium"],
  ["big alone (thinking)", ROLE_DEFAULTS.big, "default"],
] as const) {
  const t1 = Date.now();
  const r = await planWithModel({ client, model, reasoningEffort: effort }, runtime, problem);
  console.log(
    `\n[${label}] solved=${r.solved} plan=${r.plan.length} in=${r.usage.inputTokens} out=${r.usage.outputTokens} reasoning=${r.usage.reasoningTokens} ` +
      `$${r.usage.costUsd.toFixed(5)} wall=${((Date.now() - t1) / 1000).toFixed(1)}s cached=${r.usage.cacheHits}`,
  );
  if (!r.solved) console.log("  failure:", r.verdict.failure);
  if (r.solved) console.log("  final:", formatStacks(stacksOf(r.verdict.replay.final, "ON")));
}
