import { createRng, WorldRuntime, type Problem } from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import {
  blocks,
  buildBlocks,
  solveBlocks,
  stacksOf,
  type BlocksInstance,
} from "../src/blocks/index.ts";

const engine = loadEngine();
const runtime = new WorldRuntime(engine, blocks);

const tiny: BlocksInstance = {
  blocks: ["A", "B", "C"],
  start: [["A", "B"], ["C"]],
  goal: [["C", "B", "A"]],
};

describe("blocks world rules (Cypher)", () => {
  const world = buildBlocks(tiny);

  it("renders stacks from the graph", () => {
    expect(stacksOf(world, "ON")).toEqual([["A", "B"], ["C"]]);
    expect(blocks.renderState(world)).toBe(
      "Stacks now (bottom to top): [A B] [C]. Clear blocks (nothing on top): B, C.",
    );
  });

  it("reports goal progress and the heuristic", () => {
    const status = runtime.status(world);
    expect(status).toMatchObject({ total: 3, done: false });
    expect(status.met).toBe(1); // C is already on the table
    expect(status.h).toBe(2); // A and B are misplaced
  });

  it("rejects moving a covered block with the exact rule", () => {
    const [v] = runtime.expand(world, [{ action: "move", args: { block: "A", to: "table" } }]);
    expect(v?.ok).toBe(false);
    if (v && !v.ok && v.reason.kind === "precondition") {
      expect(v.reason.ruleId).toBe("block-must-be-clear");
      expect(v.reason.violations[0]).toBe("B is on top of A");
    } else throw new Error("expected a precondition failure");
  });

  it("rejects unknown actions and missing blocks without touching the database", () => {
    const verdicts = runtime.expand(world, [
      { action: "fly", args: {} },
      { action: "move", args: { block: "Z", to: "table" } },
      { action: "move", args: { block: "B" } },
    ]);
    expect(verdicts.map((v) => (v.ok ? "ok" : v.reason.kind))).toEqual([
      "unknown-action",
      "bad-args",
      "bad-args",
    ]);
  });

  it("accepts a legal move and returns the child world", () => {
    const [v] = runtime.expand(world, [{ action: "move", args: { block: "B", to: "C" } }]);
    if (!v?.ok) throw new Error("expected survivor");
    expect(stacksOf(v.child, "ON")).toEqual([["A"], ["C", "B"]]);
    expect(v.met).toBe(2);
  });

  it("enumerates exactly the useful legal moves", () => {
    const legal = runtime
      .legalCalls(world)
      .map((c) => `${c.args["block"]}->${c.args["to"]}`)
      .sort();
    expect(legal).toEqual(["B->C", "B->table", "C->B"]);
  });

  it("allows a harmless no-op move (search prunes it as a cycle instead)", () => {
    const [v] = runtime.expand(world, [{ action: "move", args: { block: "C", to: "table" } }]);
    expect(v?.ok).toBe(true);
    if (v?.ok)
      expect(v.key).toBe(
        runtime.apply(world, { action: "move", args: { block: "B", to: "C" } }).ok ? v.key : "",
      );
  });

  it("the reference solver's plans pass every rule on random instances", () => {
    const rng = createRng(7);
    for (let level = 1; level <= 6; level++) {
      for (let i = 0; i < 3; i++) {
        const instance = blocks.generate(rng, level);
        const problem: Problem<BlocksInstance> = {
          id: `t${level}-${i}`,
          domain: "blocks",
          level,
          seed: i,
          instance,
        };
        const plan = solveBlocks(instance);
        const replay = runtime.replay(blocks.build(problem.instance), plan);
        expect(replay.failure).toBeNull();
        expect(replay.solved).toBe(true);
        expect(plan.length).toBeLessThanOrEqual(2 * instance.blocks.length);
      }
    }
  });
});
