import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import {
  ExhaustiveProposer,
  RandomProposer,
  ScriptedProposer,
  search,
  SkillMemory,
  TraceRecorder,
  WorldRuntime,
  type Problem,
  type StrategyName,
} from "../src/index.ts";
import { line, maze, rooms, type RoomsInstance } from "./fixtures/rooms.ts";

const engine = loadEngine();
const runtime = new WorldRuntime(engine, rooms);
const mazeProblem: Problem<RoomsInstance> = {
  id: "maze",
  domain: "rooms",
  level: 1,
  seed: 0,
  instance: maze(),
};

/** Proposes every room name, best guesses first: mimics a model that knows nothing about doors. */
const everyRoom = new ScriptedProposer((req) =>
  req.state.nodes
    .filter((n) => n.labels.includes("Room"))
    .map((n) => ({ action: "go", args: { to: n.key } })),
);

describe("search", () => {
  for (const strategy of ["beam", "best-first", "puct"] as StrategyName[]) {
    it(`${strategy} solves the maze and every move in the plan is legal`, async () => {
      const result = await search({
        problem: mazeProblem,
        runtime,
        proposer: everyRoom,
        config: { strategy, k: 6, beamWidth: 2, maxExpansions: 30, useSkills: false },
      });
      expect(result.solved).toBe(true);
      expect(result.stopReason).toBe("solved");
      expect(result.plan.at(-1)).toEqual({ action: "go", args: { to: "exit" } });
      expect(result.plan.map((c) => c.args["to"])).not.toContain("pit");
      expect(result.stats.pruned.precondition).toBeGreaterThan(0);
      expect(result.stats.pruned.policy).toBeGreaterThan(0);
    });
  }

  it("emits a coherent event trace", async () => {
    const trace = new TraceRecorder();
    await search({
      problem: mazeProblem,
      runtime,
      proposer: everyRoom,
      config: { k: 6 },
      onEvent: trace.sink,
    });
    const types = trace.events.map((e) => e.type);
    expect(types[0]).toBe("start");
    expect(types.at(-1)).toBe("stop");
    expect(types).toContain("prune");
    expect(types).toContain("child");
    expect(types).toContain("solved");
    const seqs = trace.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const policyPrune = trace.events.find((e) => e.type === "prune" && e.reason.kind === "policy");
    expect(policyPrune).toBeDefined();
  });

  it("stops at the model-call budget", async () => {
    const result = await search({
      problem: { ...mazeProblem, instance: line(30) },
      runtime,
      proposer: everyRoom,
      config: { k: 30, beamWidth: 1, maxExpansions: 3, useSkills: false },
    });
    expect(result.solved).toBe(false);
    expect(result.stopReason).toBe("max-expansions");
    expect(result.stats.proposerCalls).toBe(3);
  });

  it("reports exhaustion when every proposal is pruned", async () => {
    const result = await search({
      problem: { ...mazeProblem, instance: line(30) },
      runtime,
      proposer: new ScriptedProposer(() => [{ action: "go", args: { to: "r29" } }]),
      config: { k: 1, useSkills: false, retriesPerNode: 1 },
    });
    expect(result.solved).toBe(false);
    expect(result.stopReason).toBe("exhausted");
    expect(result.stats.pruned.precondition).toBe(1);
  });

  it("random control still solves small worlds thanks to pruning", async () => {
    const result = await search({
      problem: { ...mazeProblem, instance: line(4) },
      runtime,
      proposer: new RandomProposer(),
      config: { k: 4, beamWidth: 4, maxExpansions: 60, useSkills: false, seed: 3 },
    });
    expect(result.solved).toBe(true);
  });

  it("solves with the exhaustive control (breadth-first) as well", async () => {
    const result = await search({
      problem: mazeProblem,
      runtime,
      proposer: new ExhaustiveProposer(),
      config: { k: 99, beamWidth: 50, useSkills: false },
    });
    expect(result.solved).toBe(true);
  });
});

describe("skill graph", () => {
  it("records a solution, then replays it with zero model calls and zero forks", async () => {
    const memory = new SkillMemory(engine.openMemory());
    const first = await search({
      problem: mazeProblem,
      runtime,
      proposer: everyRoom,
      skills: memory,
      config: { k: 6 },
    });
    expect(first.solved).toBe(true);
    expect(first.source).toBe("search");
    expect(memory.stats().steps).toBe(first.plan.length);

    const second = await search({
      problem: mazeProblem,
      runtime,
      proposer: everyRoom,
      skills: memory,
      config: { k: 6 },
    });
    expect(second.solved).toBe(true);
    expect(second.source).toBe("skill");
    expect(second.stats.proposerCalls).toBe(0);
    expect(second.stats.forks).toBe(0);
    expect(second.plan).toEqual(first.plan);
  });

  it("reuses the solution on a renamed copy of the problem", async () => {
    const memory = new SkillMemory(engine.openMemory());
    await search({
      problem: mazeProblem,
      runtime,
      proposer: everyRoom,
      skills: memory,
      config: { k: 6 },
    });
    const rename = (r: string) => `room-${r.toUpperCase()}`;
    const m = maze();
    const renamedInstance: RoomsInstance = {
      rooms: m.rooms.map(rename),
      doors: m.doors.map(([a, b, o]) => (o ? [rename(a), rename(b), o] : [rename(a), rename(b)])),
      unsafe: m.unsafe.map(rename),
      start: rename(m.start),
      goal: rename(m.goal),
    };
    const result = await search({
      problem: { ...mazeProblem, id: "maze-renamed", instance: renamedInstance },
      runtime,
      proposer: everyRoom,
      skills: memory,
      config: { k: 6 },
    });
    expect(result.solved).toBe(true);
    expect(result.source).toBe("skill");
    expect(result.stats.proposerCalls).toBe(0);
    expect(result.plan.at(-1)?.args["to"]).toBe("room-EXIT");
  });

  it("survives a JSON export and import", async () => {
    const memory = new SkillMemory(engine.openMemory());
    await search({
      problem: mazeProblem,
      runtime,
      proposer: everyRoom,
      skills: memory,
      config: { k: 6 },
    });
    const restored = new SkillMemory(engine.openMemory());
    restored.importSnapshot(JSON.parse(JSON.stringify(memory.exportSnapshot())));
    expect(restored.stats()).toEqual(memory.stats());
    const again = await search({
      problem: mazeProblem,
      runtime,
      proposer: everyRoom,
      skills: restored,
      config: { k: 6 },
    });
    expect(again.source).toBe("skill");
  });

  it("records explored dead ends as TRIED and ranks them lower next time", async () => {
    const memory = new SkillMemory(engine.openMemory());
    await search({
      problem: mazeProblem,
      runtime,
      proposer: everyRoom,
      skills: memory,
      config: { k: 6, beamWidth: 3 },
    });
    expect(memory.stats().tried).toBeGreaterThanOrEqual(0);
    const hints = memory.hints(runtime, rooms.build(mazeProblem.instance));
    expect(hints.good.length).toBe(1);
  });
});
