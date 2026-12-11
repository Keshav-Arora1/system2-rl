import { describe, expect, it } from "vitest";
import { parseDuration, parseRateLimitMessage, RateLimiter } from "../src/limiter.ts";
import { fakeClock } from "./helpers.ts";

describe("rate limit parsing", () => {
  it("parses Groq durations", () => {
    expect(parseDuration("11.1s")).toBe(11_100);
    expect(parseDuration("1m26.4s")).toBe(86_400);
    expect(parseDuration("760ms")).toBe(760);
    expect(parseDuration("2h3m4s")).toBe(7_384_000);
    expect(parseDuration("soon")).toBeNull();
  });

  it("reads the limit kind, cap and wait from a 429 message", () => {
    const info = parseRateLimitMessage(
      "Rate limit reached for model `qwen/qwen3.8-27b` in organization `org_x` service tier `on_demand` on output tokens per minute (OTPM): Limit 1000, Used 1000, Requested 185. Please try again in 11.1s. Need more tokens?",
    );
    expect(info).toEqual({ kind: "OTPM", limit: 1000, waitMs: 11_100 });
  });
});

describe("RateLimiter", () => {
  const limits = { rpm: 2, rpd: 100, tpm: 1000, tpd: 10_000, otpm: 300, concurrency: 10 };

  it("lets requests through while every cap has room", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(limits, clock);
    await limiter.acquire({ input: 100, output: 100 });
    expect(clock.slept).toEqual([]);
  });

  it("waits for the minute window when requests per minute are used up", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(limits, clock);
    await limiter.acquire({ input: 10, output: 10 });
    await limiter.acquire({ input: 10, output: 10 });
    await limiter.acquire({ input: 10, output: 10 });
    expect(clock.slept.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(60_000);
  });

  it("respects a separate output-tokens-per-minute cap", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ ...limits, rpm: 100 }, clock);
    const t = await limiter.acquire({ input: 10, output: 50 });
    limiter.settle(t, { input: 10, output: 280 });
    await limiter.acquire({ input: 10, output: 100 });
    expect(clock.slept.length).toBeGreaterThan(0);
  });

  it("learns caps and waits named by the server", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ ...limits, otpm: null }, clock);
    limiter.onRateLimited({ kind: "OTPM", limit: 1000, waitMs: 5000 });
    expect(limiter.limits.otpm).toBe(1000);
    expect(limiter.waitTime({ input: 1, output: 1 })).toBeGreaterThanOrEqual(5000);
  });

  it("cancel gives a reservation back", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ ...limits, rpm: 1 }, clock);
    const t = await limiter.acquire({ input: 1, output: 1 });
    limiter.cancel(t);
    await limiter.acquire({ input: 1, output: 1 });
    expect(clock.slept).toEqual([]);
  });

  it("tracks the daily request budget from headers", () => {
    const limiter = new RateLimiter(limits, fakeClock());
    limiter.observeHeaders(
      new Headers({ "x-ratelimit-limit-requests": "1000", "x-ratelimit-remaining-requests": "17" }),
    );
    expect(limiter.dailyRemaining().requests).toBe(17);
  });
});

/** A clock with a real timer queue: concurrent sleepers wake in time order. */
function timelineClock(start = 0) {
  let t = start;
  const timers: Array<{ at: number; resolve: () => void }> = [];
  return {
    now: () => t,
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        timers.push({ at: t + Math.max(0, ms), resolve });
      }),
    async run(): Promise<void> {
      for (let guard = 0; guard < 10_000; guard++) {
        await new Promise((r) => setTimeout(r, 0));
        if (timers.length === 0) return;
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift() as { at: number; resolve: () => void };
        t = Math.max(t, next.at);
        next.resolve();
      }
    },
  };
}

describe("adaptive pacing", () => {
  const limits = { rpm: 60, rpd: 100_000, tpm: 1_000_000, tpd: null, otpm: null, concurrency: 100 };

  it("queues a crowd of concurrent requests instead of starting them together", async () => {
    const clock = timelineClock();
    const limiter = new RateLimiter(limits, clock);
    const starts: number[] = [];
    const all = Array.from({ length: 14 }, async () => {
      await limiter.acquire({ input: 1, output: 1 });
      starts.push(clock.now());
    });
    await clock.run();
    await Promise.all(all);
    starts.sort((a, b) => a - b);
    // A burst of 6 may start at once, then one per second (60 per minute).
    expect(starts.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    const gaps = starts.slice(6).map((s, i) => s - (starts[i + 5] as number));
    expect(gaps.every((g) => g >= 999)).toBe(true);
  });

  it("halves the rate on a 429, pauses, and earns the rate back with successes", async () => {
    const clock = timelineClock();
    const limiter = new RateLimiter(limits, clock);
    expect(limiter.rate).toBe(60);
    limiter.onRateLimited({ kind: null, limit: null, waitMs: null });
    expect(limiter.rate).toBe(30);
    expect(limiter.waitTime({ input: 1, output: 1 })).toBeGreaterThanOrEqual(1000);
    limiter.onRateLimited({ kind: null, limit: null, waitMs: null });
    expect(limiter.rate).toBe(15);
    // Repeated 429s pause longer (1 s, then 2 s).
    expect(limiter.waitTime({ input: 1, output: 1 })).toBeGreaterThanOrEqual(2000);
    const p = limiter.acquire({ input: 1, output: 1 });
    await clock.run();
    const ticket = await p;
    limiter.settle(ticket, { input: 1, output: 1 });
    expect(limiter.rate).toBe(16);
  });

  it("makes requests already waiting re-queue after a 429", async () => {
    const clock = timelineClock();
    const limiter = new RateLimiter({ ...limits, rpm: 6 }, clock); // burst 1, one per 10 s
    const starts: number[] = [];
    const first = await limiter.acquire({ input: 1, output: 1 });
    void first;
    const waiting = [1, 2].map(async () => {
      await limiter.acquire({ input: 1, output: 1 });
      starts.push(clock.now());
    });
    // The server answers the first request with a 429 while the others wait.
    limiter.onRateLimited({ kind: null, limit: null, waitMs: 30_000 });
    await clock.run();
    await Promise.all(waiting);
    // Nobody started before the server's pause ended.
    expect(Math.min(...starts)).toBeGreaterThanOrEqual(30_000);
  });
});
