/** `s2rl doctor`: what works on this machine, in one screen. */
import { forkBench } from "@s2rl/domains";
import { MODELS, ROLE_DEFAULTS } from "@s2rl/llm";
import { loadNative } from "@s2rl/relate/node";
import type { GraphEngine } from "@s2rl/relate";
import { color, mask, table } from "../format.ts";

export function doctorCommand(engine: GraphEngine): void {
  const native = loadNative();
  console.log(color.bold("SYSTEM2-RL doctor"));
  console.log(`node ${process.version}`);
  console.log(
    `relate backend: ${engine.info.backend} (${engine.info.relateVersion})${engine.info.note ? color.dim(`  ${engine.info.note}`) : ""}`,
  );
  console.log(
    `native library: ${native.ok ? color.ok("loads") : color.warn(`unavailable: ${native.reason}`)}`,
  );
  console.log(
    `.rl files: ${engine.canOpenFiles ? color.ok("supported") : color.warn("not with this backend (skill graph saves as JSON)")}`,
  );
  console.log(
    `GROQ_API_KEY: ${process.env["GROQ_API_KEY"] ? color.ok(mask(process.env["GROQ_API_KEY"])) : color.warn("not set (replay mode still works)")}`,
  );
  console.log("");
  console.log(color.bold("Model roles"));
  const rows = [["role", "model", "price in/out per 1M", "free-tier limits"]];
  for (const [role, id] of Object.entries(ROLE_DEFAULTS)) {
    const m = MODELS[id];
    if (!m) continue;
    rows.push([
      role,
      m.label,
      m.pricing ? `$${m.pricing.input} / $${m.pricing.output}` : "not published",
      `${m.limits.rpd} req/day, ${m.limits.tpm} tok/min${m.limits.otpm ? `, ${m.limits.otpm} out/min` : ""}${m.limits.tpd ? `, ${m.limits.tpd / 1000}K tok/day` : ""}`,
    ]);
  }
  console.log(table(rows));
  console.log("");
  const r = forkBench(engine, { level: 6, k: 5, rounds: 20 });
  console.log(color.bold("Fork speed (Blocks World, 14 blocks, 5 candidates)"));
  console.log(
    `  all 5 candidates: p50 ${r.p50Ms.toFixed(1)} ms, p90 ${r.p90Ms.toFixed(1)} ms; one fork ${r.perForkMs.toFixed(2)} ms`,
  );
}
