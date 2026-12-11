/**
 * Fast paths must never change answers. For every domain that declares a
 * code heuristic or a `mutable` region, these tests walk random legal
 * trajectories and check, at every state:
 *  - the code heuristic equals the Cypher heuristic,
 *  - the patched child snapshot equals a full read of the database,
 *  - every fork mode (copy, restore, transaction) gives the same verdicts.
 */
import {
  createRng,
  exactKey,
  normalizeSnapshot,
  WorldRuntime,
  type ActionCall,
  type DomainSpec,
} from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import { DOMAINS } from "../src/index.ts";

const engine = loadEngine();

function verdictSignature(
  runtime: WorldRuntime,
  world: Parameters<WorldRuntime["expand"]>[0],
  calls: ActionCall[],
): string[] {
  return runtime
    .expand(world, calls)
    .map((v) =>
      v.ok
        ? `ok:${v.key}:${v.h}:${v.met}/${v.total}`
        : `no:${"ruleId" in v.reason ? v.reason.ruleId : v.reason.kind}`,
    );
}

for (const [id, spec] of Object.entries(DOMAINS)) {
  const domain = spec as unknown as DomainSpec<unknown>;
  describe(`${id}: fast paths agree with Cypher`, () => {
    it("on random legal trajectories", () => {
      const runtime = new WorldRuntime(engine, domain);
      const rng = createRng(1234);
      const modes =
        engine.info.backend === "native"
          ? (["transaction", "copy"] as const)
          : (["restore", "copy"] as const);
      for (const level of domain.levels.slice(0, 3).map((l) => l.level)) {
        const instance = domain.generate(rng, level);
        let world = domain.build(instance);
        for (let step = 0; step < 8; step++) {
          if (domain.heuristic?.fn) {
            expect(domain.heuristic.fn(world)).toBe(runtime.heuristicByCypher(world));
          }
          const legal = runtime.legalCalls(world);
          if (legal.length === 0) break;
          const sample = rng.shuffle([...legal]).slice(0, 4);
          const illegalish: ActionCall[] = [
            ...sample,
            { action: domain.actions[0]?.name ?? "x", args: {} },
          ];
          const signatures = modes.map((mode) => {
            runtime.setForkMode(mode);
            return verdictSignature(runtime, world, illegalish);
          });
          runtime.setForkMode(null);
          expect(signatures[1]).toEqual(signatures[0]);
          const pick = sample[0] as ActionCall;
          const verdict = runtime.apply(world, pick);
          if (!verdict.ok) throw new Error(`legal move ${JSON.stringify(pick)} was rejected`);
          const full = runtime.applyFullRead(world, pick);
          expect(full).not.toBeNull();
          expect(normalizeSnapshot(verdict.child)).toEqual(normalizeSnapshot(full!));
          expect(verdict.key).toBe(exactKey(full!));
          world = verdict.child;
        }
      }
    });
  });
}
