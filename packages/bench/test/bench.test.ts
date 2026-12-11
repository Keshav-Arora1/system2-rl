import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CassetteClient,
  MemoryCassette,
  type ChatClient,
  type ChatRequest,
  type ChatResponse,
} from "@s2rl/llm";
import { loadEngine } from "@s2rl/relate/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildReport,
  freezeSuite,
  generateProblems,
  getSetup,
  loadSuite,
  readResults,
  reportMarkdown,
  runBenchmark,
  solveRateSvg,
  verifySuite,
  wilson,
} from "../src/index.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bench-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Answers every planner request with the reference plan, and every proposer request with nothing. */
class OracleClient implements ChatClient {
  calls = 0;
  readonly plans: Map<string, string>;
  constructor(plans: Map<string, string>) {
    this.plans = plans;
  }
  async complete(req: ChatRequest): Promise<ChatResponse> {
    this.calls++;
    const user = req.messages.find((m) => m.role === "user")?.content ?? "";
    const text =
      [...this.plans.entries()].find(([goal]) => user.includes(goal))?.[1] ?? '{"plan": []}';
    return {
      text,
      usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 20, reasoningTokens: 0 },
      model: req.model,
      finishReason: "stop",
      latencyMs: 5,
      cached: false,
    };
  }
}

describe("suites", () => {
  it("are deterministic and verifiable", () => {
    const a = generateProblems("t", "blocks", [1, 2], 2);
    const b = generateProblems("t", "blocks", [1, 2], 2);
    expect(a).toEqual(b);
    expect(a.map((p) => p.id)).toEqual([
      "blocks-L1-01",
      "blocks-L1-02",
      "blocks-L2-01",
      "blocks-L2-02",
    ]);
    expect(a.every((p) => typeof p.referenceLength === "number")).toBe(true);

    const suiteDir = join(dir, "suite");
    freezeSuite(suiteDir, {
      name: "t",
      domains: [{ domain: "blocks", levels: [1, 2], perLevel: 2 }],
    });
    expect(verifySuite(suiteDir).ok).toBe(true);
    expect(loadSuite(suiteDir)).toHaveLength(4);

    writeFileSync(
      join(suiteDir, "blocks.jsonl"),
      readFileSync(join(suiteDir, "blocks.jsonl"), "utf8").replace("blocks-L1-01", "blocks-L1-99"),
    );
    const tampered = verifySuite(suiteDir);
    expect(tampered.ok).toBe(false);
    expect(tampered.problems[0]).toContain("does not match");
  });

  it("refuses to overwrite a frozen suite with different content", () => {
    const suiteDir = join(dir, "suite");
    freezeSuite(suiteDir, { name: "t", domains: [{ domain: "blocks", levels: [1], perLevel: 1 }] });
    expect(() =>
      freezeSuite(suiteDir, {
        name: "other",
        domains: [{ domain: "blocks", levels: [1], perLevel: 1 }],
      }),
    ).toThrow(/never overwritten/);
  });
});

describe("runner", () => {
  it("runs solo and no-model setups, resumes, and reports", async () => {
    const problems = generateProblems("t", "blocks", [1], 2);
    const { blocks, solveBlocks } = await import("@s2rl/domains");
    const plans = new Map(
      problems.map((p) => [
        blocks.describeGoal(p.instance as never),
        JSON.stringify({
          plan: solveBlocks(p.instance as never).map((c) => [
            "move",
            c.args["block"],
            c.args["to"],
          ]),
        }),
      ]),
    );
    const oracle = new OracleClient(plans);
    const client = new CassetteClient(oracle, new MemoryCassette(), "record");
    const engine = loadEngine();
    const setups = [getSetup("big-solo"), getSetup("heuristic")];
    const first = await runBenchmark({ run: "t", outDir: dir, problems, setups, engine, client });
    expect(first.completed).toBe(4);
    const again = await runBenchmark({ run: "t", outDir: dir, problems, setups, engine, client });
    expect(again.completed).toBe(0);
    expect(again.skipped).toBe(4);

    const records = readResults(dir);
    expect(records.filter((r) => r.setup === "big-solo").every((r) => r.solved)).toBe(true);
    const report = buildReport("t", records);
    expect(report.totals.find((t) => t.setup === "big-solo")?.rate).toBe(1);
    expect(reportMarkdown(report)).toContain("| Qwen3.8-27B thinking (high), alone | 2/2 (100%)");
    expect(solveRateSvg(report, "blocks")).toContain("<svg");
  });
});

/** Returns the given answers in order, one per call. */
class QueueClient implements ChatClient {
  readonly requests: ChatRequest[] = [];
  readonly #texts: string[];
  constructor(texts: string[]) {
    this.#texts = [...texts];
  }
  async complete(req: ChatRequest): Promise<ChatResponse> {
    this.requests.push(req);
    return {
      text: this.#texts.shift() ?? '{"plan": []}',
      usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 20, reasoningTokens: 0 },
      model: req.model,
      finishReason: "stop",
      latencyMs: 5,
      cached: false,
    };
  }
}

describe("recorded answers", () => {
  it("keep identical tasks apart, so a replay reproduces each task's own answer", async () => {
    const { solveHanoi } = await import("@s2rl/domains");
    const [task] = generateProblems("t", "hanoi", [1], 1);
    if (!task) throw new Error("no task generated");
    // A suite can contain the same instance twice under two ids (suite v2 has Hanoi twins).
    const problems = [task, { ...task, id: `${task.id}-twin` }];
    const instance = task.instance as { disks: number; pegs: string[]; from: string; to: string };
    const via = instance.pegs.find((p) => p !== instance.from && p !== instance.to) as string;
    const moves = solveHanoi(instance.disks, instance.from, instance.to, via).map((c) => [
      "move",
      c.args["from"],
      c.args["to"],
    ]);
    // The model happens to answer the first copy fully and stop one move short on the second.
    const model = new QueueClient([
      JSON.stringify({ plan: moves }),
      JSON.stringify({ plan: moves.slice(0, -1) }),
    ]);
    const store = new MemoryCassette();
    const engine = loadEngine();
    const setups = [getSetup("slm-solo")];
    const solvedById = (outDir: string) =>
      Object.fromEntries(readResults(outDir).map((r) => [r.problemId, r.solved]));

    const recorded = join(dir, "recorded");
    await runBenchmark({
      run: "rec",
      outDir: recorded,
      problems,
      setups,
      engine,
      client: new CassetteClient(model, store, "record"),
    });
    expect(model.requests).toHaveLength(2);
    expect(solvedById(recorded)).toEqual({ [task.id]: true, [`${task.id}-twin`]: false });

    const replayed = join(dir, "replayed");
    const summary = await runBenchmark({
      run: "rep",
      outDir: replayed,
      problems,
      setups,
      engine,
      client: new CassetteClient(null, store, "replay"),
    });
    expect(summary.failed).toEqual([]);
    expect(solvedById(replayed)).toEqual(solvedById(recorded));
  });
});

describe("wilson", () => {
  it("matches known values", () => {
    const { low, high } = wilson(8, 10);
    expect(low).toBeCloseTo(0.49, 2);
    expect(high).toBeCloseTo(0.943, 2);
    expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
  });
});
