import { blocks, type BlocksInstance } from "@s2rl/domains";
import { createRng, search, WorldRuntime, type Problem } from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import { domainBrief, LlmProposer, planWithModel, proposerMessages } from "../src/index.ts";
import { ScriptedClient } from "./helpers.ts";

const runtime = new WorldRuntime(loadEngine(), blocks);
const instance: BlocksInstance = {
  blocks: ["A", "B", "C"],
  start: [["A", "B"], ["C"]],
  goal: [["C", "B", "A"]],
};
const problem: Problem<BlocksInstance> = {
  id: "abc",
  domain: "blocks",
  level: 1,
  seed: 0,
  instance,
};

describe("prompts", () => {
  it("are generated from the domain spec", () => {
    const brief = domainBrief(blocks);
    expect(brief).toContain("move(block, to)");
    expect(brief).toContain("You can only move a block that has nothing on top of it.");
    const messages = proposerMessages({
      domain: blocks,
      goalText: blocks.describeGoal(instance),
      state: blocks.build(instance),
      depth: 0,
      path: [],
      tried: [],
      rejected: [
        { call: { action: "move", args: { block: "A", to: "C" } }, why: "B is on top of A" },
      ],
      k: 3,
      hints: [],
      runtime,
      rng: createRng(1),
    });
    expect(messages[0]?.content).toContain("exactly 3 different moves");
    expect(messages[1]?.content).toContain(
      "Now: Stacks now (bottom to top): [A B] [C]. Clear blocks (nothing on top): B, C.",
    );
    expect(messages[1]?.content).toContain(
      "Rejected here (do not repeat): move(A, C): B is on top of A",
    );
  });
});

describe("LlmProposer", () => {
  it("parses moves in any common shape and reports the rest", async () => {
    const client = new ScriptedClient([
      '{"moves": [["move","B","table"], {"action":"move","args":{"block":"C","to":"B"}}, "move(B, C)", ["fly","A"]]}',
    ]);
    const proposer = new LlmProposer({
      client,
      model: "openai/gpt-oss-20b",
      reasoningEffort: "low",
    });
    const proposal = await proposer.propose({
      domain: blocks,
      goalText: "",
      state: blocks.build(instance),
      depth: 0,
      path: [],
      tried: [],
      rejected: [],
      k: 4,
      hints: [],
      runtime,
      rng: createRng(1),
    });
    expect(proposal.calls).toEqual([
      { action: "move", args: { block: "B", to: "table" } },
      { action: "move", args: { block: "C", to: "B" } },
      { action: "move", args: { block: "B", to: "C" } },
    ]);
    expect(proposal.unparsable[0]).toContain('unknown action "fly"');
    expect(proposal.usage.calls).toBe(1);
    expect(proposal.usage.costUsd).toBeCloseTo((100 * 0.075 + 50 * 0.3) / 1e6, 12);
    expect(client.requests[0]).toMatchObject({
      model: "openai/gpt-oss-20b",
      json: false,
      reasoningEffort: "low",
    });
  });

  it("drives a real search to the goal (model scripted, rules real)", async () => {
    // Start [A B] [C], goal [C B A]. Each answer mixes an illegal move with a good one.
    const client = new ScriptedClient([
      '{"moves": [["move","A","C"], ["move","B","C"], ["move","B","table"]]}',
      '{"moves": [["move","C","B"], ["move","A","B"]]}',
    ]);
    const result = await search({
      problem,
      runtime,
      proposer: new LlmProposer({ client, model: "openai/gpt-oss-20b" }),
      config: { k: 3, beamWidth: 1, useSkills: false, retriesPerNode: 0 },
    });
    expect(result.solved).toBe(true);
    expect(result.plan).toEqual([
      { action: "move", args: { block: "B", to: "C" } },
      { action: "move", args: { block: "A", to: "B" } },
    ]);
    expect(result.stats.pruned.precondition).toBe(2);
    expect(result.usage.calls).toBe(2);
    expect(result.stats.proposerCalls).toBe(2);
  });
});

describe("planWithModel", () => {
  it("judges a one-shot plan move by move", async () => {
    const client = new ScriptedClient(['Plan: {"plan": [["move","A","table"]]}']);
    const r = await planWithModel(
      { client, model: "qwen/qwen3.8-27b", reasoningEffort: "default" },
      runtime,
      problem,
    );
    expect(r.solved).toBe(false);
    expect(r.verdict.failureRule).toBe("block-must-be-clear");
    expect(r.attempts).toHaveLength(1);
  });

  it("feeds the exact failure back and accepts a corrected plan", async () => {
    const client = new ScriptedClient([
      '{"plan": [["move","A","table"]]}',
      '{"plan": [["move","B","table"], ["move","B","C"], ["move","A","B"]]}',
    ]);
    const r = await planWithModel(
      { client, model: "qwen/qwen3.8-27b", reasoningEffort: "default", retries: 1 },
      runtime,
      problem,
    );
    expect(r.solved).toBe(true);
    expect(r.attempts).toHaveLength(2);
    const feedback = client.requests[1]?.messages.at(-1)?.content ?? "";
    expect(feedback).toContain(
      "step 1 move(A, table): You can only move a block that has nothing on top of it.",
    );
    expect(r.usage.calls).toBe(2);
  });

  it("treats an answer without a plan as a failure", async () => {
    const client = new ScriptedClient(["I cannot do that."]);
    const r = await planWithModel({ client, model: "qwen/qwen3.8-27b" }, runtime, problem);
    expect(r.solved).toBe(false);
    expect(r.verdict.failure).toMatch(/no plan|goal is not reached/);
  });
});

describe("FrontierProposer", () => {
  it("shows only legal moves, records what Relate screened out, and skips the model when a move wins", async () => {
    const { FrontierProposer } = await import("../src/index.ts");
    // Start [A B] [C], goal [C B A]: from [A] [C B] the move A->B wins outright.
    const client = new ScriptedClient(['{"pick": [2, 1]}']);
    const proposer = new FrontierProposer({
      client,
      model: "nvidia/nemotron-3.5-bolt-e4b",
      reasoningEffort: "none",
    });
    const result = await search({
      problem,
      runtime,
      proposer,
      config: { k: 2, beamWidth: 1, useSkills: false, retriesPerNode: 0 },
    });
    expect(result.solved).toBe(true);
    // The first expansion asks the model; the winning move is found without a call.
    expect(result.usage.calls).toBeLessThanOrEqual(1);
    const prompt = client.requests[0]?.messages[1]?.content ?? "";
    expect(prompt).toContain("Moves:\n1) ");
    expect(prompt).not.toContain("move(A, ");
  });
});
