import { WorldRuntime } from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import { blocks } from "../src/index.ts";

describe("goal-only mode", () => {
  it("ignores the domain heuristic and estimates moves left from goal facts", () => {
    const engine = loadEngine();
    const world = blocks.build({
      blocks: ["A", "B", "C"],
      start: [["A", "B"], ["C"]],
      goal: [["C", "B", "A"]],
    });
    const withH = new WorldRuntime(engine, blocks);
    const goalOnly = new WorldRuntime(engine, blocks, { useHeuristic: false });
    expect(withH.status(world).h).toBe(2);
    const s = goalOnly.status(world);
    expect(s.h).toBe(s.total - s.met);
    expect(goalOnly.usesHeuristic).toBe(false);
  });
});
