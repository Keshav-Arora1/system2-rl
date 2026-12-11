/**
 * Client-side pacing for free-tier quotas. Three layers, all per (model, key):
 *
 *  1. Adaptive pacing. Callers wait in one first-in-first-out queue per
 *     (model, key). A token bucket lets them start at `rate` per minute with a
 *     small burst. A 429 halves the rate and pauses the queue; every success
 *     adds one request per minute back, up to the model's published limit
 *     (AIMD, as in TCP congestion control). A crowd of concurrent requests
 *     therefore leaves the queue one by one instead of waking together and
 *     failing together.
 *  2. Hard caps from the provider's published limits: requests and tokens per
 *     minute and per day, output tokens per minute, requests in flight.
 *  3. Server hints: "try again in 11.1s" (Groq), "retryDelay" (Google),
 *     `x-ratelimit-*` headers. NVIDIA NIM sends none, which is why layer 1
 *     exists: it finds the real limit by itself.
 */
import type { Limits } from "./models.ts";

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new Error("aborted"));
        return;
      }
      const timer = setTimeout(
        () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        Math.max(0, ms),
      );
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason ?? new Error("aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
};

interface Entry {
  at: number;
  input: number;
  output: number;
}

export interface Ticket {
  id: number;
  input: number;
  output: number;
}

interface Waiter {
  estimate: { input: number; output: number };
  resolve: (ticket: Ticket) => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export type LimitKind = "RPM" | "RPD" | "TPM" | "TPD" | "OTPM" | "ITPM";

export interface RateLimitInfo {
  kind: LimitKind | null;
  limit: number | null;
  waitMs: number | null;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** Parse Groq durations like "1m26.4s", "11.1s", "760ms", "2h3m4s". */
export function parseDuration(text: string): number | null {
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0;
  let matched = false;
  for (const m of text.matchAll(re)) {
    matched = true;
    const v = Number(m[1]);
    const unit = m[2];
    total +=
      unit === "ms" ? v : unit === "s" ? v * 1000 : unit === "m" ? v * MINUTE : v * 3_600_000;
  }
  return matched ? Math.round(total) : null;
}

/** Read the limit kind, the limit and the suggested wait out of a 429 message. */
export function parseRateLimitMessage(message: string): RateLimitInfo {
  const kind = /\((RPM|RPD|TPM|TPD|OTPM|ITPM)\)/.exec(message)?.[1] as LimitKind | undefined;
  const limit = /Limit\s+(\d+)/.exec(message)?.[1];
  // Groq: "try again in 11.1s"; Google: "Please retry in 17.3s" or "retryDelay": "17s".
  const wait =
    /try again in\s+([\dhms.]+)/i.exec(message)?.[1] ??
    /retry in\s+([\dhms.]+)/i.exec(message)?.[1] ??
    /"retryDelay"\s*:\s*"([\dhms.]+)"/i.exec(message)?.[1];
  const daily = /PerDay|per day|RPD|TPD/i.test(message);
  return {
    kind: kind ?? (daily ? "RPD" : null),
    limit: limit ? Number(limit) : null,
    waitMs: wait ? parseDuration(wait) : null,
  };
}

export class RateLimiter {
  readonly limits: Limits;
  readonly #clock: Clock;
  readonly #log: Entry[] = [];
  readonly #pending = new Map<number, Entry>();
  readonly #queue: Waiter[] = [];
  #pumping = false;
  #nextId = 0;
  #blockedUntil = 0;
  #inFlight = 0;
  #dailyRequests: number;
  #dailyTokens: number;
  #lastRefill: number;
  #avgOutput = 400;
  // Adaptive pacing: a token bucket refilled at `#rate` requests per minute.
  #rate: number;
  #tokens: number;
  #tokensAt: number;
  /** Consecutive 429s without a success in between. */
  #streak = 0;

  constructor(limits: Limits, clock: Clock = realClock) {
    this.limits = { ...limits };
    this.#clock = clock;
    this.#dailyRequests = limits.rpd;
    this.#dailyTokens = limits.tpd ?? Number.POSITIVE_INFINITY;
    this.#lastRefill = clock.now();
    this.#rate = limits.rpm;
    this.#tokens = this.#burst();
    this.#tokensAt = clock.now();
  }

  /** Requests per minute the pacer currently allows (adapts to 429s). */
  get rate(): number {
    return this.#rate;
  }

  /** Typical output size seen so far; used to estimate requests before they run. */
  get typicalOutput(): number {
    return this.#avgOutput;
  }

  /** Requests currently in flight on this limiter. */
  get inFlight(): number {
    return this.#inFlight;
  }

  /** Callers waiting for a start slot. */
  get queued(): number {
    return this.#queue.length;
  }

  /** Wait in line until a request of this size may start, then reserve it. */
  acquire(estimate: { input: number; output: number }, signal?: AbortSignal): Promise<Ticket> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("aborted"));
    return new Promise<Ticket>((resolve, reject) => {
      const waiter: Waiter = { estimate, resolve, reject };
      if (signal) {
        waiter.signal = signal;
        waiter.onAbort = () => {
          const i = this.#queue.indexOf(waiter);
          if (i >= 0) {
            this.#queue.splice(i, 1);
            reject(signal.reason ?? new Error("aborted"));
          }
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.#queue.push(waiter);
      void this.#pump();
    });
  }

  /** Estimated milliseconds before a new request could start here, queue included. Used to pick a key. */
  waitTime(estimate: { input: number; output: number }): number {
    const now = this.#clock.now();
    return this.#headWait(estimate, now) + this.#queue.length * this.#interval();
  }

  /** Wait imposed by quotas and server pauses only (no queueing). Above a limit, a run should pause. */
  hardWait(estimate: { input: number; output: number }): number {
    const now = this.#clock.now();
    return Math.max(this.#blockedUntil - now, this.#capsWait(estimate, now));
  }

  /** Replace a reservation's estimate with what the request really used. A success speeds the pacer up. */
  settle(ticket: Ticket, actual: { input: number; output: number }): void {
    const entry = this.#pending.get(ticket.id);
    if (entry) this.#inFlight = Math.max(0, this.#inFlight - 1);
    this.#pending.delete(ticket.id);
    this.#dailyTokens += ticket.input + ticket.output - (actual.input + actual.output);
    if (entry) {
      entry.input = actual.input;
      entry.output = actual.output;
    }
    this.#avgOutput = Math.round(0.7 * this.#avgOutput + 0.3 * actual.output);
    this.#streak = 0;
    this.#rate = Math.min(this.limits.rpm, this.#rate + 1);
  }

  /** Undo a reservation for a request that got no answer; its token is given back. */
  cancel(ticket: Ticket): void {
    const entry = this.#pending.get(ticket.id);
    this.#pending.delete(ticket.id);
    if (!entry) return;
    this.#inFlight = Math.max(0, this.#inFlight - 1);
    const i = this.#log.indexOf(entry);
    if (i >= 0) this.#log.splice(i, 1);
    this.#dailyRequests += 1;
    this.#dailyTokens += ticket.input + ticket.output;
    this.#refillTokens(this.#clock.now());
    this.#tokens = Math.min(this.#burst(), this.#tokens + 1);
  }

  /**
   * The server said 429: halve the rate, pause the queue (the server's hint,
   * or 1 s, 2 s, 4 s ... for repeated 429s), and remember any cap it named.
   * After the pause exactly one request may start; the rest follow at the new rate.
   */
  onRateLimited(info: RateLimitInfo): void {
    const now = this.#clock.now();
    this.#streak++;
    if (info.kind === "RPM" && info.limit !== null) this.limits.rpm = info.limit;
    this.#rate = Math.max(this.#minRate(), Math.min(this.limits.rpm, this.#rate / 2));
    const base = info.waitMs ?? Math.min(MINUTE, 1000 * 2 ** (this.#streak - 1));
    const pause = base + 250 + Math.floor(Math.random() * 0.1 * base);
    this.#blockedUntil = Math.max(this.#blockedUntil, now + pause);
    this.#tokens = 1;
    this.#tokensAt = this.#blockedUntil;
    if (info.limit === null || info.kind === null) return;
    switch (info.kind) {
      case "TPM":
        this.limits.tpm = info.limit;
        break;
      case "OTPM":
        this.limits.otpm = info.limit;
        break;
      case "RPD":
        this.limits.rpd = info.limit;
        break;
      case "TPD":
        this.limits.tpd = info.limit;
        break;
      default:
        break;
    }
  }

  /** Sync with `x-ratelimit-*` headers (remaining requests per day, remaining tokens per minute). */
  observeHeaders(headers: { get(name: string): string | null }): void {
    const remainingRequests = Number(headers.get("x-ratelimit-remaining-requests"));
    const limitRequests = Number(headers.get("x-ratelimit-limit-requests"));
    if (Number.isFinite(limitRequests) && limitRequests > 0) this.limits.rpd = limitRequests;
    if (
      Number.isFinite(remainingRequests) &&
      headers.get("x-ratelimit-remaining-requests") !== null
    ) {
      this.#dailyRequests = Math.min(this.#dailyRequests, remainingRequests);
    }
    const limitTokens = Number(headers.get("x-ratelimit-limit-tokens"));
    if (Number.isFinite(limitTokens) && limitTokens > 0) this.limits.tpm = limitTokens;
  }

  /** Requests and tokens left today, as far as this process knows. */
  dailyRemaining(): { requests: number; tokens: number | null } {
    this.#refillDaily(this.#clock.now());
    return {
      requests: Math.floor(this.#dailyRequests),
      tokens: this.limits.tpd === null ? null : Math.floor(this.#dailyTokens),
    };
  }

  /** Release waiters one at a time, as pacing and caps allow. Only one pump runs at a time. */
  async #pump(): Promise<void> {
    if (this.#pumping) return;
    this.#pumping = true;
    try {
      while (this.#queue.length > 0) {
        const head = this.#queue[0] as Waiter;
        const wait = this.#headWait(head.estimate, this.#clock.now());
        if (wait > 0) {
          await this.#clock.sleep(wait);
          continue;
        }
        this.#queue.shift();
        if (head.signal && head.onAbort) head.signal.removeEventListener("abort", head.onAbort);
        this.#tokens -= 1;
        head.resolve(this.#reserve(head.estimate));
      }
    } finally {
      this.#pumping = false;
    }
  }

  #reserve(estimate: { input: number; output: number }): Ticket {
    const entry: Entry = { at: this.#clock.now(), input: estimate.input, output: estimate.output };
    const id = this.#nextId++;
    this.#inFlight++;
    this.#pending.set(id, entry);
    this.#log.push(entry);
    this.#dailyRequests -= 1;
    this.#dailyTokens -= estimate.input + estimate.output;
    return { id, input: estimate.input, output: estimate.output };
  }

  /** How long the head of the queue must still wait: server pause, pacing tokens, hard caps. */
  #headWait(estimate: { input: number; output: number }, now: number): number {
    let wait = Math.max(0, this.#blockedUntil - now);
    if (wait === 0) {
      this.#refillTokens(now);
      if (this.#tokens < 1) wait = Math.ceil((1 - this.#tokens) * this.#interval());
    }
    return Math.max(wait, this.#capsWait(estimate, now));
  }

  #refillTokens(now: number): void {
    if (now <= this.#tokensAt) return;
    this.#tokens = Math.min(
      this.#burst(),
      this.#tokens + ((now - this.#tokensAt) * this.#rate) / MINUTE,
    );
    this.#tokensAt = now;
  }

  #interval(): number {
    return MINUTE / this.#rate;
  }

  /** Requests that may start back to back before pacing applies. */
  #burst(): number {
    return Math.max(1, Math.min(6, Math.floor(this.limits.rpm / 6)));
  }

  /** Lowest pace after repeated 429s; low enough to settle under a throttled endpoint. */
  #minRate(): number {
    return Math.max(0.5, Math.min(2, this.limits.rpm / 16));
  }

  /** Waits imposed by the hard caps (everything except pacing and pauses). */
  #capsWait(estimate: { input: number; output: number }, now: number): number {
    this.#refillDaily(now);
    this.#prune(now);
    let wait = 0;
    if (this.#inFlight >= this.limits.concurrency) wait = 40;
    const inWindow = this.#log;
    const requests = inWindow.length;
    const tokens = inWindow.reduce((a, e) => a + e.input + e.output, 0);
    const output = inWindow.reduce((a, e) => a + e.output, 0);
    const oldest = inWindow[0]?.at ?? now;
    const untilOldestExpires = Math.max(0, oldest + MINUTE - now) + 25;
    if (requests + 1 > this.limits.rpm) wait = Math.max(wait, untilOldestExpires);
    // A request larger than a whole window can never fit; let it run alone once the window is empty.
    const size = estimate.input + estimate.output;
    if (inWindow.length > 0 && tokens + size > this.limits.tpm)
      wait = Math.max(wait, this.#timeUntilFits(now, "tokens", this.limits.tpm - size));
    if (
      this.limits.otpm !== null &&
      inWindow.length > 0 &&
      output + estimate.output > this.limits.otpm
    ) {
      wait = Math.max(wait, this.#timeUntilFits(now, "output", this.limits.otpm - estimate.output));
    }
    if (this.#dailyRequests < 1)
      wait = Math.max(wait, Math.ceil((1 - this.#dailyRequests) * (DAY / this.limits.rpd)));
    if (this.limits.tpd !== null && this.#dailyTokens < size) {
      wait = Math.max(wait, Math.ceil((size - this.#dailyTokens) * (DAY / this.limits.tpd)));
    }
    return wait;
  }

  #timeUntilFits(now: number, what: "tokens" | "output", budget: number): number {
    let used = this.#log.reduce(
      (a, e) => a + (what === "tokens" ? e.input + e.output : e.output),
      0,
    );
    for (const entry of this.#log) {
      if (used <= budget) break;
      used -= what === "tokens" ? entry.input + entry.output : entry.output;
      if (used <= budget) return Math.max(0, entry.at + MINUTE - now) + 25;
    }
    const last = this.#log[this.#log.length - 1];
    return last ? Math.max(0, last.at + MINUTE - now) + 25 : 0;
  }

  #prune(now: number): void {
    while (this.#log.length > 0 && (this.#log[0] as Entry).at + MINUTE <= now) this.#log.shift();
  }

  #refillDaily(now: number): void {
    const elapsed = now - this.#lastRefill;
    if (elapsed <= 0) return;
    this.#lastRefill = now;
    this.#dailyRequests = Math.min(
      this.limits.rpd,
      this.#dailyRequests + (elapsed * this.limits.rpd) / DAY,
    );
    if (this.limits.tpd !== null) {
      this.#dailyTokens = Math.min(
        this.limits.tpd,
        this.#dailyTokens + (elapsed * this.limits.tpd) / DAY,
      );
    }
  }
}
