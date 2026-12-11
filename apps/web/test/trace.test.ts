import type { SearchEvent } from "@s2rl/engine";
import { describe, expect, it } from "vitest";
import { frameAt, tickKind, worldOf } from "../src/data/trace.ts";

const usage = {
  calls: 1,
  inputTokens: 100,
  cachedInputTokens: 0,
  outputTokens: 40,
  reasoningTokens: 0,
  costUsd: 0.0001,
  latencyMs: 10,
  cacheHits: 0,
};
const world = { nodes: [{ key: "a", labels: ["Block"], props: {} }], rels: [] };

const events: SearchEvent[] = [
  {
    type: "start",
    problemId: "p",
    domain: "blocks",
    strategy: "beam",
    proposer: "x",
    k: 2,
    beamWidth: 1,
    root: 0,
    rootKey: "r",
    status: { met: 0, total: 2, done: false, h: 2 },
    state: world,
    seq: 0,
    at: 0,
  },
  { type: "expand", node: 0, depth: 0, attempt: 0, seq: 1, at: 1 },
  { type: "propose", node: 0, calls: [], hints: 0, unparsable: [], usage, ms: 5, seq: 2, at: 2 },
  {
    type: "prune",
    node: 0,
    call: { action: "move", args: { block: "a", to: "a" } },
    reason: { kind: "precondition", ruleId: "not-onto-itself", text: "No.", violations: ["x"] },
    ms: 0.1,
    seq: 3,
    at: 3,
  },
  {
    type: "child",
    node: 0,
    child: 1,
    call: { action: "move", args: { block: "a", to: "table" } },
    key: "k1",
    depth: 1,
    g: 1,
    h: 0,
    met: 2,
    total: 2,
    done: true,
    rank: 1,
    forkMs: 1.5,
    ms: 2,
    state: world,
    seq: 4,
    at: 4,
  },
  {
    type: "solved",
    node: -1,
    plan: [{ action: "move", args: { block: "a", to: "table" } }],
    cost: 1,
    source: "search",
    seq: 5,
    at: 5,
  },
  { type: "stop", reason: "solved", seq: 6, at: 6 },
];

describe("frameAt", () => {
  it("rebuilds the tree, ledger and latest rejection at any time", () => {
    const early = frameAt(events, 3);
    expect(early.nodes.size).toBe(1);
    expect(early.usage.calls).toBe(1);
    expect(early.prunedByRule.get("not-onto-itself")).toBe(1);
    expect(early.lastPrune?.call.args["to"]).toBe("a");
    expect(early.solved).toBe(false);

    const end = frameAt(events, events.length - 1);
    expect(end.nodes.size).toBe(2);
    expect(end.solved).toBe(true);
    expect(end.path).toEqual([0, 1]);
    expect(end.forks).toBe(1);
    expect(end.stop).toBe("solved");
    expect(worldOf(end)).toEqual(world);
  });

  it("classifies timeline ticks", () => {
    expect(events.map(tickKind)).toEqual([null, null, "model", "pruned", "kept", null, null]);
  });
});
