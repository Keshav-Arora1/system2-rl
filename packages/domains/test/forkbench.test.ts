import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import { forkBench } from "../src/forkbench.ts";

describe("forkBench", () => {
  it("measures K-candidate evaluation on the active backend", () => {
    const result = forkBench(loadEngine(), { level: 3, k: 5, rounds: 5 });
    expect(result.k).toBe(5);
    expect(result.nodes).toBe(9);
    expect(result.p50Ms).toBeGreaterThan(0);
    expect(result.perForkMs).toBeGreaterThan(0);
    // Generous ceiling: this is a smoke test, not a performance gate.
    expect(result.p50Ms).toBeLessThan(500);
  });
});
