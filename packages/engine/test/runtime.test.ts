import { loadEngine } from "@s2rl/relate/node";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  exactKey,
  judgePlan,
  normalizeSnapshot,
  WorldRuntime,
  type ActionCall,
} from "../src/index.ts";
import { maze, rooms } from "./fixtures/rooms.ts";

const engine = loadEngine();
const runtime = new WorldRuntime(engine, rooms);
const problem = { id: "maze", domain: "rooms", level: 1, seed: 0, instance: maze() };
const start = rooms.build(problem.instance);

describe("WorldRuntime", () => {
  it("prunes each kind of bad move with its rule id", () => {
    const verdicts = runtime.expand(start, [
      { action: "go", args: { to: "vault" } }, // no door from hall
      { action: "go", args: { to: "pit" } }, // door exists, but pit is unsafe (policy, checked in the fork)
      { action: "go", args: { to: "lab" } }, // fine
      { action: "teleport", args: { to: "exit" } },
    ]);
    const summary = verdicts.map((v) =>
      v.ok ? "ok" : "ruleId" in v.reason ? v.reason.ruleId : v.reason.kind,
    );
    expect(summary).toEqual(["door-exists", "stay-safe", "ok", "unknown-action"]);
    const policy = verdicts[1];
    expect(policy && !policy.ok && policy.reason.kind).toBe("policy");
  });

  it("checks preconditions before forking, so rejected moves cost no fork", () => {
    const before = runtime.counters.forks;
    runtime.expand(start, [{ action: "go", args: { to: "vault" } }]);
    expect(runtime.counters.forks).toBe(before);
    runtime.expand(start, [{ action: "go", args: { to: "lab" } }]);
    expect(runtime.counters.forks).toBe(before + 1);
  });

  it("enforces locked doors", () => {
    const [toLab] = runtime.expand(start, [{ action: "go", args: { to: "lab" } }]);
    if (!toLab?.ok) throw new Error("expected lab to be reachable");
    const [toVault] = runtime.expand(toLab.child, [{ action: "go", args: { to: "vault" } }]);
    expect(toVault?.ok).toBe(false);
    if (toVault && !toVault.ok && "ruleId" in toVault.reason)
      expect(toVault.reason.ruleId).toBe("door-unlocked");
  });

  it("never mutates the parent world (fork isolation, property-based)", () => {
    const targets = problem.instance.rooms;
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...targets), { minLength: 1, maxLength: 6 }),
        (moves) => {
          const before = exactKey(start);
          runtime.expand(
            start,
            moves.map((to): ActionCall => ({ action: "go", args: { to } })),
          );
          expect(exactKey(start)).toBe(before);
          // And a fresh status read of the parent is unchanged.
          expect(runtime.status(start).met).toBe(0);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("legalCalls matches the rules exactly", () => {
    expect(runtime.legalCalls(start).map((c) => c.args["to"])).toEqual(["lab"]);
  });

  it("judgePlan explains the first broken rule", () => {
    const bad = judgePlan(runtime, problem, [
      { action: "go", args: { to: "lab" } },
      { action: "go", args: { to: "vault" } },
    ]);
    expect(bad.solved).toBe(false);
    expect(bad.failedAt).toBe(1);
    expect(bad.failureRule).toBe("door-unlocked");
    expect(bad.failure).toContain("step 2 go(vault)");

    const good = judgePlan(runtime, problem, [
      { action: "go", args: { to: "lab" } },
      { action: "go", args: { to: "office" } },
      { action: "go", args: { to: "exit" } },
    ]);
    expect(good).toMatchObject({ solved: true, valid: true, length: 3, failure: null });

    const short = judgePlan(runtime, problem, [{ action: "go", args: { to: "lab" } }]);
    expect(short.failureRule).toBe("goal-not-reached");
  });

  it("round-trips snapshots through Relate unchanged", () => {
    const [v] = runtime.expand(start, [{ action: "go", args: { to: "lab" } }]);
    if (!v?.ok) throw new Error("expected survivor");
    const again = runtime.apply(v.child, { action: "go", args: { to: "hall" } });
    if (!again.ok) throw new Error("expected survivor");
    expect(normalizeSnapshot(again.child)).toEqual(normalizeSnapshot(start));
    expect(again.key).toBe(exactKey(start));
  });
});
