/**
 * Calibration: where do models alone start failing? Runs the one-shot
 * baselines on a few seeds per level (cheap: one call each).
 *   pnpm tsx packages/llm/scripts/calibrate.ts <domain> <levels,comma> <seeds,comma> [small|big|both]
 */
import { getDomain } from "@s2rl/domains";
import { createRng, deriveSeed, WorldRuntime, type Problem } from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { createChatClient, loadDotEnv, planWithModel, ROLE_DEFAULTS } from "../src/node.ts";

loadDotEnv("../../.env");
const domainId = process.argv[2] ?? "blocks";
const levels = (process.argv[3] ?? "4,6").split(",").map(Number);
const seeds = (process.argv[4] ?? "1,2").split(",").map(Number);
const which = process.argv[5] ?? "both";
const domain = getDomain(domainId);
const runtime = new WorldRuntime(loadEngine(), domain);
const client = createChatClient({
  cassette: "../../.s2rl/cassettes/calibrate.jsonl",
  mode: "record",
  groq: {
    onWait: (w) =>
      process.stdout.write(
        `  (wait ${(w.ms / 1000).toFixed(0)}s ${w.model.split("/").pop()} ${w.reason})\n`,
      ),
  },
});

for (const level of levels) {
  for (const s of seeds) {
    const seed = deriveSeed("calibrate", domainId, level, s);
    const problem: Problem = {
      id: `${domainId}-L${level}-${s}`,
      domain: domainId,
      level,
      seed,
      instance: domain.generate(createRng(seed), level),
    };
    const ref = domain.reference?.(problem.instance as never)?.length ?? "?";
    const setups = [
      ...(which !== "big" ? [["small", ROLE_DEFAULTS.small, "medium"] as const] : []),
      ...(which !== "small" ? [["big", ROLE_DEFAULTS.big, "default"] as const] : []),
    ];
    for (const [label, model, effort] of setups) {
      const t0 = Date.now();
      try {
        const r = await planWithModel({ client, model, reasoningEffort: effort }, runtime, problem);
        console.log(
          `${problem.id} ref=${ref} ${label.padEnd(5)} solved=${r.solved ? "YES" : "no "} len=${r.plan.length} out=${r.usage.outputTokens} $${r.usage.costUsd.toFixed(4)} ${((Date.now() - t0) / 1000).toFixed(0)}s${r.solved ? "" : ` :: ${r.verdict.failure}`}`,
        );
      } catch (err) {
        console.log(`${problem.id} ${label} ERROR ${(err as Error).message.slice(0, 200)}`);
      }
    }
  }
}
