import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CassetteClient, cassetteKey, MemoryCassette } from "../src/cassette.ts";
import { extractJson, extractList } from "../src/json.ts";
import { FileCassette } from "../src/node.ts";
import { CassetteMissError } from "../src/types.ts";
import { ScriptedClient } from "./helpers.ts";

const req = { model: "m", messages: [{ role: "user" as const, content: "x" }] };

describe("cassettes", () => {
  it("records once and replays without calling the model again", async () => {
    const inner = new ScriptedClient(["first", "second"]);
    const store = new MemoryCassette();
    const recording = new CassetteClient(inner, store, "record");
    expect((await recording.complete(req)).text).toBe("first");
    const again = await recording.complete(req);
    expect(again.text).toBe("first");
    expect(again.cached).toBe(true);
    expect(inner.requests).toHaveLength(1);

    const replay = new CassetteClient(null, store, "replay");
    expect((await replay.complete(req)).text).toBe("first");
    await expect(replay.complete({ ...req, sample: 2 })).rejects.toBeInstanceOf(CassetteMissError);
  });

  it("refresh always calls the model and overwrites", async () => {
    const inner = new ScriptedClient(["a", "b"]);
    const store = new MemoryCassette();
    const refresh = new CassetteClient(inner, store, "refresh");
    await refresh.complete(req);
    await refresh.complete(req);
    expect(store.get(cassetteKey(req))?.response.text).toBe("b");
  });

  it("keys differ when anything that changes the answer differs", () => {
    expect(cassetteKey(req)).not.toBe(cassetteKey({ ...req, temperature: 0.5 }));
    expect(cassetteKey(req)).not.toBe(cassetteKey({ ...req, sample: 1 }));
    expect(cassetteKey(req)).not.toBe(cassetteKey({ ...req, scope: "task-1" }));
    expect(cassetteKey(req)).toBe(cassetteKey({ messages: req.messages, model: "m" }));
  });

  it("scoped requests find their own answer first, then one recorded before scopes existed", async () => {
    const store = new MemoryCassette();
    await new CassetteClient(new ScriptedClient(["old"]), store, "record").complete(req);
    const replay = new CassetteClient(null, store, "replay");
    expect((await replay.complete({ ...req, scope: "task-1" })).text).toBe("old");

    await new CassetteClient(new ScriptedClient(["own"]), store, "refresh").complete({
      ...req,
      scope: "task-2",
    });
    expect((await replay.complete({ ...req, scope: "task-2" })).text).toBe("own");
    expect((await replay.complete({ ...req, scope: "task-1" })).text).toBe("old");
  });

  it("persists to a JSONL file and survives a torn last line", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cassette-"));
    try {
      const path = join(dir, "c.jsonl");
      const store = new FileCassette(path);
      await new CassetteClient(new ScriptedClient(["saved"]), store, "record").complete(req);
      const text = readFileSync(path, "utf8");
      expect(text.trim().split("\n")).toHaveLength(1);
      // simulate a crash mid-write
      await import("node:fs").then((fs) => fs.appendFileSync(path, '{"key": "broken'));
      const reopened = new FileCassette(path);
      expect(reopened.size()).toBe(1);
      expect(reopened.get(cassetteKey(req))?.response.text).toBe("saved");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("extractJson", () => {
  it("finds JSON inside prose and code fences", () => {
    expect(extractJson('Sure!\n```json\n{"moves": [["move","A","table"]]}\n```')).toEqual({
      moves: [["move", "A", "table"]],
    });
  });

  it("prefers the last object that has the wanted key", () => {
    const text = 'Thinking {"draft": 1} ... final: {"plan": [["move","B","C"]]} trailing {"x": 2}';
    expect(extractJson(text, "plan")).toEqual({ plan: [["move", "B", "C"]] });
  });

  it("repairs trailing commas", () => {
    expect(extractJson('{"moves": [["move","A","table"],]}')).toEqual({
      moves: [["move", "A", "table"]],
    });
  });

  it("repairs a mismatched closer (seen from gpt-oss-120b)", () => {
    const text =
      '{"moves": [["request_approval", "o2"], ["refund", "o2"], ["close_ticket", "t1"]} }';
    expect(extractJson(text, "moves")).toEqual({
      moves: [
        ["request_approval", "o2"],
        ["refund", "o2"],
        ["close_ticket", "t1"],
      ],
    });
  });

  it("closes JSON cut off at the end of the text", () => {
    expect(extractJson('{"moves": [["move","A","table"]', "moves")).toEqual({
      moves: [["move", "A", "table"]],
    });
  });

  it("ignores braces inside strings", () => {
    expect(extractJson('{"why": "use } carefully", "moves": []}')).toEqual({
      why: "use } carefully",
      moves: [],
    });
  });

  it("returns undefined when there is no JSON", () => {
    expect(extractJson("no json here")).toBeUndefined();
  });

  it("extractList accepts objects, bare arrays and single moves", () => {
    expect(extractList({ moves: [1, 2] }, "moves")).toEqual([1, 2]);
    expect(extractList([["move", "A", "B"]], "moves")).toEqual([["move", "A", "B"]]);
    expect(extractList(["move", "A", "B"], "moves")).toEqual([["move", "A", "B"]]);
    expect(extractList({ steps: [3] }, "moves")).toEqual([3]);
  });
});
