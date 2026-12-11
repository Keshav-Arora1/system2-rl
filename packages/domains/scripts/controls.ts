/**
 * No-model controls on the same problems: how far does search + Relate get
 * without any language model? Costs no API tokens.
 *   pnpm tsx packages/domains/scripts/controls.ts <level> <seed,...>
 */
import {
  createRng,
  ExhaustiveProposer,
  LegalRandomProposer,
  RandomProposer,
  search,
  WorldRuntime,
  type Problem,
  type Proposer,
} from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { blocks } from "../src/blocks/index.ts";

const level = Number(process.argv[2] ?? 4);
const seeds = (process.argv[3] ?? "21").split(",").map(Number);
const runtime = new WorldRuntime(loadEngine(), blocks);
const setups: Array<
  [string, Proposer, { k: number; beamWidth: number; maxExpansions: number; maxForks: number }]
> = [
  [
    "random (any move)",
    new RandomProposer(),
    { k: 4, beamWidth: 2, maxExpansions: 40, maxForks: 2000 },
  ],
  [
    "random legal",
    new LegalRandomProposer(),
    { k: 4, beamWidth: 2, maxExpansions: 40, maxForks: 2000 },
  ],
  [
    "all legal (BFS-like, 40 exp)",
    new ExhaustiveProposer(),
    { k: 99, beamWidth: 2, maxExpansions: 40, maxForks: 2000 },
  ],
  [
    "all legal, wide beam, 2000 forks",
    new ExhaustiveProposer(),
    { k: 99, beamWidth: 40, maxExpansions: 400, maxForks: 2000 },
  ],
];
for (const seed of seeds) {
  const problem: Problem = {
    id: `L${level}s${seed}`,
    domain: "blocks",
    level,
    seed,
    instance: blocks.generate(createRng(seed), level),
  };
  for (const [label, proposer, cfg] of setups) {
    const r = await search({
      problem,
      runtime,
      proposer,
      config: { ...cfg, useSkills: false, seed },
    });
    console.log(
      `${problem.id} ${label.padEnd(34)} solved=${r.solved ? "YES" : "no "} plan=${r.plan.length} expansions=${r.stats.expansions} forks=${r.stats.forks} stop=${r.stopReason}`,
    );
  }
}
