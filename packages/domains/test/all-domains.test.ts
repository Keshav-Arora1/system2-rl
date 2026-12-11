/**
 * Contract tests every registered domain must pass. A new domain gets these
 * for free once it is in the registry.
 */
import {
  canonicalize,
  createRng,
  deriveSeed,
  exactKey,
  WorldRuntime,
  type DomainSpec,
} from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import { DOMAINS } from "../src/index.ts";

const engine = loadEngine();

for (const [id, spec] of Object.entries(DOMAINS)) {
  const domain = spec as unknown as DomainSpec<unknown>;
  describe(`domain contract: ${id}`, () => {
    const runtime = new WorldRuntime(engine, domain);

    it("has unique action names, rule ids per action, and texts for every rule", () => {
      const names = domain.actions.map((a) => a.name);
      expect(new Set(names).size).toBe(names.length);
      for (const action of domain.actions) {
        expect(action.summary.length).toBeGreaterThan(5);
        for (const rule of action.pre) {
          expect(rule.text.endsWith(".")).toBe(true);
          expect(rule.cypher).toContain("violation");
        }
      }
      for (const rule of domain.invariants) expect(rule.cypher).toContain("violation");
    });

    it("generates deterministic instances whose reference plans pass every rule", () => {
      for (const { level } of domain.levels) {
        for (let i = 0; i < 3; i++) {
          const seed = deriveSeed("contract", id, level, i);
          const a = domain.generate(createRng(seed), level);
          const b = domain.generate(createRng(seed), level);
          expect(a).toEqual(b);
          const start = domain.build(a);
          expect(runtime.status(start).done).toBe(false);
          const plan = domain.reference?.(a);
          expect(plan, `${id} L${level} has no reference plan`).toBeTruthy();
          const replay = runtime.replay(start, plan ?? []);
          expect(replay.failure, JSON.stringify(replay.failure)).toBeNull();
          expect(replay.solved).toBe(true);
        }
      }
    });

    it("renders goal and state as text for prompts", () => {
      const instance = domain.generate(createRng(5), domain.levels[0]?.level ?? 1);
      const world = domain.build(instance);
      expect(domain.describeGoal(instance).length).toBeGreaterThan(10);
      expect(domain.renderState(world).length).toBeGreaterThan(10);
    });

    it("enumerates well-formed candidates that include every reference move", () => {
      for (let i = 0; i < 3; i++) {
        const instance = domain.generate(createRng(9 + i), domain.levels[0]?.level ?? 1);
        let world = domain.build(instance);
        // Candidates may be rejected by rules, but never because they are malformed.
        for (const v of runtime.expand(world, runtime.legalCalls(world, false))) {
          if (!v.ok) expect(["precondition", "invariant", "policy"]).toContain(v.reason.kind);
        }
        // Completeness: each move of a correct plan is among the enumerated candidates.
        for (const call of domain.reference?.(instance) ?? []) {
          const ids = runtime.legalCalls(world, false).map((c) => JSON.stringify(c.args));
          expect(ids).toContain(JSON.stringify(call.args));
          const next = runtime.apply(world, call);
          if (!next.ok) throw new Error(`reference move rejected: ${JSON.stringify(next.reason)}`);
          world = next.child;
        }
      }
    });

    it("gives the start world a stable canonical key", () => {
      const instance = domain.generate(createRng(13), domain.levels[0]?.level ?? 1);
      const world = domain.build(instance);
      expect(canonicalize(world, domain.identityProps).key).toBe(
        canonicalize(structuredClone(world), domain.identityProps).key,
      );
      expect(exactKey(world)).toHaveLength(32);
    });
  });
}
