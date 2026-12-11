import { blocks } from "@s2rl/domains";
import { parseCall, WorldRuntime } from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import { numberedList, parsePlan } from "../src/planner.ts";
import { ScriptedClient } from "./helpers.ts";
import { planWithModel } from "../src/planner.ts";

const runtime = new WorldRuntime(loadEngine(), blocks);

describe("plan parsing", () => {
  it("reads prose moves like 'move D to table'", () => {
    expect(parseCall(blocks, "move D to table")).toEqual({
      action: "move",
      args: { block: "D", to: "table" },
    });
    expect(parseCall(blocks, "3. move B onto C.")).toEqual({
      action: "move",
      args: { block: "B", to: "C" },
    });
    expect(parseCall(blocks, "move A on top of B")).toEqual({
      action: "move",
      args: { block: "A", to: "B" },
    });
  });

  it("finds the last numbered list when there is no JSON", () => {
    const text =
      "Plan draft:\n1. move A to table\n2. move B to A\nFinal plan:\n1. move D to table\n2. move E to D\n";
    expect(numberedList(text)).toEqual(["move D to table", "move E to D"]);
    const { plan } = parsePlan(runtime, text);
    expect(plan).toEqual([
      { action: "move", args: { block: "D", to: "table" } },
      { action: "move", args: { block: "E", to: "D" } },
    ]);
  });

  it("prefers a JSON plan when present", () => {
    const { plan } = parsePlan(runtime, '1. move X to Y\n{"plan": [["move","A","table"]]}');
    expect(plan).toEqual([{ action: "move", args: { block: "A", to: "table" } }]);
  });

  it("accepts a bare JSON array after 'JSON Plan:'", () => {
    const { plan } = parsePlan(
      runtime,
      'JSON Plan:\n[\n["move", "F", "table"],\n["move", "G", "table"]\n]',
    );
    expect(plan).toHaveLength(2);
  });

  it("asks once to restate an unreadable answer as JSON, and charges that call", async () => {
    const client = new ScriptedClient([
      "I would first move the top blocks off, then rebuild.",
      '{"plan": [["move","B","C"],["move","A","B"]]}',
    ]);
    const problem = {
      id: "p",
      domain: "blocks",
      level: 1,
      seed: 0,
      instance: { blocks: ["A", "B", "C"], start: [["A", "B"], ["C"]], goal: [["C", "B", "A"]] },
    };
    const r = await planWithModel(
      { client, model: "qwen/qwen3.8-27b", reasoningEffort: "high" },
      runtime,
      problem,
    );
    expect(r.solved).toBe(true);
    expect(r.usage.calls).toBe(2);
    expect(client.requests[1]?.reasoningEffort).toBe("none");
  });
});
