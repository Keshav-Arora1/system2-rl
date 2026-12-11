/**
 * Record/replay for model calls ("cassettes").
 *
 * Every response is stored under a hash of the exact request. Replaying a
 * benchmark then needs no API key, costs nothing, and produces the same
 * search, the same plans and the same numbers. Benchmarks are only
 * reproducible this way: sampled model output is not deterministic.
 */
import { sha256Hex, stableStringify } from "@s2rl/engine";
import {
  CassetteMissError,
  type ChatClient,
  type ChatRequest,
  type ChatResponse,
} from "./types.ts";

export interface CassetteEntry {
  key: string;
  request: ChatRequest;
  response: ChatResponse;
  recordedAt: string;
}

export interface CassetteStore {
  get(key: string): CassetteEntry | undefined;
  put(entry: CassetteEntry): void;
  size(): number;
}

/**
 * - `record`: use a recorded answer when there is one, otherwise call the API and record it.
 * - `replay`: recorded answers only; a missing one is an error (CI and reproductions).
 * - `refresh`: always call the API and overwrite the recording.
 * - `off`: always call the API, record nothing.
 */
export type CassetteMode = "record" | "replay" | "refresh" | "off";

export function cassetteKey(req: ChatRequest): string {
  return sha256Hex(
    stableStringify({
      model: req.model,
      messages: req.messages,
      temperature: req.temperature,
      topP: req.topP,
      maxTokens: req.maxTokens,
      reasoningEffort: req.reasoningEffort,
      reasoningFormat: req.reasoningFormat,
      json: req.json,
      seed: req.seed,
      sample: req.sample,
      scope: req.scope,
    }),
  );
}

/** A client that tags every request with the task it belongs to (see `ChatRequest.scope`). */
export function withScope(client: ChatClient, scope: string): ChatClient {
  return { complete: (req, options) => client.complete({ ...req, scope }, options) };
}

export class MemoryCassette implements CassetteStore {
  readonly #entries = new Map<string, CassetteEntry>();
  get(key: string): CassetteEntry | undefined {
    return this.#entries.get(key);
  }
  put(entry: CassetteEntry): void {
    this.#entries.set(entry.key, entry);
  }
  size(): number {
    return this.#entries.size;
  }
  entries(): CassetteEntry[] {
    return [...this.#entries.values()];
  }
}

export class CassetteClient implements ChatClient {
  readonly #inner: ChatClient | null;
  readonly #store: CassetteStore;
  readonly #mode: CassetteMode;
  hits = 0;
  misses = 0;

  constructor(inner: ChatClient | null, store: CassetteStore, mode: CassetteMode) {
    this.#inner = inner;
    this.#store = store;
    this.#mode = mode;
  }

  get mode(): CassetteMode {
    return this.#mode;
  }

  async complete(req: ChatRequest, options: { signal?: AbortSignal } = {}): Promise<ChatResponse> {
    const key = cassetteKey(req);
    if (this.#mode === "record" || this.#mode === "replay") {
      // Answers recorded before requests carried a scope are stored under the unscoped key.
      const { scope, ...unscoped } = req;
      const hit =
        this.#store.get(key) ??
        (scope === undefined ? undefined : this.#store.get(cassetteKey(unscoped)));
      if (hit) {
        this.hits++;
        return { ...hit.response, cached: true };
      }
    }
    if (this.#mode === "replay" || !this.#inner) throw new CassetteMissError(key, req.model);
    this.misses++;
    const response = await this.#inner.complete(req, options);
    if (this.#mode !== "off") {
      this.#store.put({
        key,
        request: req,
        response: { ...response, cached: false },
        recordedAt: new Date().toISOString(),
      });
    }
    return response;
  }
}
