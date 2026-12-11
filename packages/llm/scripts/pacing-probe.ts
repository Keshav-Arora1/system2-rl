/**
 * Pacing probe: send N concurrent small-model requests through the real
 * client and print progress every 15 s (status codes, current rate per key),
 * so a slow endpoint shows its behavior instead of a silent timeout.
 *   pnpm tsx packages/llm/scripts/pacing-probe.ts [n] [timeoutSeconds]
 */
import { loadDotEnv, RouterClient } from "../src/node.ts";

loadDotEnv("../../.env");
const n = Number(process.argv[2] ?? 30);
const budgetMs = Number(process.argv[3] ?? 240) * 1000;
const MODEL = "nvidia/nemotron-3.5-bolt-e4b";
const statuses: Array<{ at: number; status: number; ms: number }> = [];
const t0 = Date.now();
const countingFetch = (async (url: string, init: RequestInit) => {
  const sent = Date.now();
  try {
    const res = await fetch(url, init);
    statuses.push({ at: Date.now() - t0, status: res.status, ms: Date.now() - sent });
    return res;
  } catch (err) {
    statuses.push({ at: Date.now() - t0, status: -1, ms: Date.now() - sent });
    throw err;
  }
}) as unknown as typeof globalThis.fetch;
const router = new RouterClient(process.env, { fetch: countingFetch, requestTimeoutMs: 45_000 });
const client = router.clientFor(MODEL);
const filler = Array.from(
  { length: 40 },
  (_, i) => `${i + 1}) move(B${i}, table) -> goal facts 3/14`,
).join("\n");
let done = 0;
const report = () => {
  const by = new Map<number, number>();
  for (const s of statuses) by.set(s.status, (by.get(s.status) ?? 0) + 1);
  const rates = Array.from({ length: client.keyCount }, (_, k) =>
    client.limiter(MODEL, k).rate.toFixed(1),
  ).join(" / ");
  const ok = statuses
    .filter((s) => s.status === 200)
    .map((s) => s.ms)
    .sort((a, b) => a - b);
  console.log(
    `t=${Math.round((Date.now() - t0) / 1000)}s done ${done}/${n}; HTTP ${[...by.entries()].map(([c, k]) => `${c}x${k}`).join(" ")}; rate/key ${rates} rpm; server time p50 ${ok[Math.floor(ok.length / 2)] ?? "-"}ms`,
  );
};
const timer = setInterval(report, 15_000);
const abort = AbortSignal.timeout(budgetMs);
await Promise.allSettled(
  Array.from({ length: n }, async (_, i) => {
    await client.complete(
      {
        model: MODEL,
        messages: [
          {
            role: "user",
            content: `Pick 4 moves by number. Reply with JSON only {"pick":[...]}\n${filler}\nrequest ${i}`,
          },
        ],
        maxTokens: 64,
        reasoningEffort: "none",
      },
      { signal: abort },
    );
    done++;
  }),
);
clearInterval(timer);
report();
const elapsedMin = (Date.now() - t0) / 60_000;
console.log(
  `throughput: ${(done / elapsedMin).toFixed(1)} completed requests per minute over ${elapsedMin.toFixed(1)} min`,
);
