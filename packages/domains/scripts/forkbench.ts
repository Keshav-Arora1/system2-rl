import { loadEngine } from "@s2rl/relate/node";
import { forkBench } from "../src/forkbench.ts";

const backend = (process.argv[2] ?? "auto") as "auto" | "wasm" | "native";
const engine = loadEngine(backend);
for (const level of [1, 3, 6]) {
  for (const k of [3, 5]) {
    const r = forkBench(engine, { level, k, rounds: 40 });
    console.log(
      `${r.backend.padEnd(7)} blocks L${level} (${String(r.nodes).padStart(2)} nodes, ${String(r.rels).padStart(2)} rels) K=${k}: ` +
        `p50 ${r.p50Ms.toFixed(2)} ms  p90 ${r.p90Ms.toFixed(2)} ms  per fork ${r.perForkMs.toFixed(2)} ms  reject ${r.perRejectMs.toFixed(3)} ms`,
    );
  }
}
