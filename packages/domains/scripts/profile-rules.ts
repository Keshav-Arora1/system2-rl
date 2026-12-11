import { createRng, loadSnapshot, LOAD_WORLD_CYPHER } from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { blocks } from "../src/blocks/index.ts";

const engine = loadEngine((process.argv[2] ?? "auto") as "auto");
const instance = blocks.generate(createRng(42), 6);
const world = blocks.build(instance);
const db = engine.openMemory();
loadSnapshot(db, world);
const legal = db.run<{ block: string; to: string }>(blocks.actions[0]!.enumerate!).rows[0]!;

const queries: Array<[string, string, Record<string, unknown>]> = [
  ["RETURN 1", "RETURN 1 AS x", {}],
  ...blocks.actions[0]!.pre.map(
    (r) => [`pre:${r.id}`, r.cypher, legal] as [string, string, Record<string, unknown>],
  ),
  ...blocks.invariants.map(
    (r) => [`inv:${r.id}`, r.cypher, {}] as [string, string, Record<string, unknown>],
  ),
  ["goal", blocks.goal.cypher, {}],
  ["heuristic", blocks.heuristic!.cypher, {}],
  [
    "read nodes",
    "MATCH (n) RETURN n.key AS key, labels(n) AS labels, properties(n) AS props ORDER BY key",
    {},
  ],
  [
    "read rels",
    "MATCH (a)-[r]->(b) RETURN type(r) AS type, a.key AS from, b.key AS to, properties(r) AS props ORDER BY from, type, to",
    {},
  ],
  ["enumerate", blocks.actions[0]!.enumerate!, {}],
];

for (const [label, q, params] of queries) {
  const times: number[] = [];
  let engineMs = 0;
  for (let i = 0; i < 50; i++) {
    const t0 = performance.now();
    const r = db.run(q, params as never);
    times.push(performance.now() - t0);
    engineMs += r.elapsedMs;
  }
  times.sort((a, b) => a - b);
  console.log(
    `${engine.info.backend} ${label.padEnd(32)} wall p50 ${times[25]!.toFixed(3)} ms   engine avg ${(engineMs / 50).toFixed(3)} ms`,
  );
}
// load cost
const fresh = engine.openMemory();
const lt: number[] = [];
for (let i = 0; i < 30; i++) {
  fresh.reset();
  const t0 = performance.now();
  loadSnapshot(fresh, world);
  lt.push(performance.now() - t0);
}
lt.sort((a, b) => a - b);
console.log(
  `${engine.info.backend} load world (${world.nodes.length} nodes)        wall p50 ${lt[15]!.toFixed(3)} ms`,
);
const rt: number[] = [];
for (let i = 0; i < 30; i++) {
  const t0 = performance.now();
  fresh.reset();
  rt.push(performance.now() - t0);
}
rt.sort((a, b) => a - b);
console.log(
  `${engine.info.backend} reset                            wall p50 ${rt[15]!.toFixed(3)} ms`,
);
void LOAD_WORLD_CYPHER;
