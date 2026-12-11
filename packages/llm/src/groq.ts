/**
 * One chat client for every OpenAI-compatible provider (Groq, NVIDIA NIM,
 * Google AI Studio), with pacing that keeps free-tier keys out of trouble:
 *
 *  - Each (model, key) pair has its own limiter: requests and tokens per
 *    minute, per day, output tokens per minute, and requests in flight.
 *  - With several keys (NIM has two), each request goes to the key that can
 *    start soonest.
 *  - 429: wait as long as the server says ("try again in 11s", Google's
 *    "retryDelay"), or back off exponentially when it says nothing, and try
 *    another key meanwhile. A wait longer than `maxWaitMs` (a daily quota)
 *    raises QuotaExhaustedError so long runs can stop and resume.
 *  - 5xx, 503 "high demand", network errors: exponential backoff with jitter.
 *
 * Keys only ever go into the Authorization header.
 */
import { modelProfile } from "./models.ts";
import { parseRateLimitMessage, RateLimiter, realClock, type Clock } from "./limiter.ts";
import { PROVIDERS, providerKeys, type ProviderId, type ProviderSpec } from "./providers.ts";
import {
  ProviderError,
  QuotaExhaustedError,
  type ChatClient,
  type ChatRequest,
  type ChatResponse,
} from "./types.ts";

export interface CompatClientOptions {
  provider?: ProviderSpec;
  /** One or more keys; requests rotate to the key that can start soonest. */
  apiKey?: string;
  apiKeys?: string[];
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  clock?: Clock;
  /** Retries for 5xx/network failures (429s are retried separately). */
  maxRetries?: number;
  /** Longest single rate-limit wait before giving up with QuotaExhaustedError. */
  maxWaitMs?: number;
  /** Max consecutive 429 retries for one request. */
  max429Retries?: number;
  /**
   * Give up on one HTTP attempt after this long and retry it (default 90 s).
   * Some endpoints queue requests silently instead of answering 429; without
   * a timeout one stuck request stalls a whole search.
   */
  requestTimeoutMs?: number;
  userAgent?: string;
  /** Called whenever the client waits, so CLIs can show "waiting 11s for the token window". */
  onWait?: (info: { model: string; ms: number; reason: string }) => void;
}

/** Kept for older call sites: a Groq client is the compat client with the Groq provider. */
export type GroqClientOptions = CompatClientOptions & { apiKey: string };

interface WireResponse {
  id?: string;
  model?: string;
  choices?: Array<{
    message?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

interface WireError {
  error?: {
    message?: string;
    type?: string;
    code?: string | number;
    status?: string;
    failed_generation?: string;
  };
}

/** Rough token estimate (about 4 characters per token) used only for pacing. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function toWireBody(
  req: ChatRequest,
  provider: ProviderSpec = PROVIDERS.groq,
): Record<string, unknown> {
  const body: Record<string, unknown> = { model: req.model, messages: req.messages };
  if (req.temperature !== undefined) body["temperature"] = req.temperature;
  if (req.topP !== undefined) body["top_p"] = req.topP;
  if (req.maxTokens !== undefined) body[provider.maxTokensField] = req.maxTokens;
  if (req.seed !== undefined) body["seed"] = req.seed;
  if (req.json && provider.json) body["response_format"] = { type: "json_object" };
  const efforts = modelProfile(req.model).efforts;
  if (req.reasoningEffort && efforts.includes(req.reasoningEffort)) {
    if (provider.thinking === "chat_template_kwargs") {
      body["chat_template_kwargs"] = { enable_thinking: req.reasoningEffort !== "none" };
    } else if (provider.thinking === "reasoning_effort" && req.reasoningEffort !== "default") {
      body["reasoning_effort"] = req.reasoningEffort;
    } else if (provider.id === "groq") {
      body["reasoning_effort"] = req.reasoningEffort;
    }
  }
  if (provider.id === "groq" && req.reasoningFormat && efforts.length > 0) {
    if (req.model.startsWith("openai/gpt-oss"))
      body["include_reasoning"] = req.reasoningFormat === "parsed";
    else body["reasoning_format"] = req.reasoningFormat;
  }
  return body;
}

function parseError(raw: string): WireError {
  try {
    const parsed = JSON.parse(raw) as WireError | WireError[];
    return Array.isArray(parsed) ? (parsed[0] ?? {}) : parsed;
  } catch {
    return {};
  }
}

export class OpenAICompatClient implements ChatClient {
  readonly provider: ProviderSpec;
  readonly #keys: string[];
  readonly #baseUrl: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #clock: Clock;
  readonly #maxRetries: number;
  readonly #maxWaitMs: number;
  readonly #max429: number;
  readonly #timeoutMs: number;
  readonly #userAgent: string;
  readonly #onWait: CompatClientOptions["onWait"];
  readonly #limiters = new Map<string, RateLimiter>();

  constructor(options: CompatClientOptions) {
    this.provider = options.provider ?? PROVIDERS.groq;
    const keys = [...(options.apiKeys ?? []), ...(options.apiKey ? [options.apiKey] : [])]
      .map((k) => k.trim())
      .filter((k) => k.length >= 10);
    if (keys.length === 0) {
      throw new ProviderError(
        `${this.provider.keyEnv[0] ?? "API key"} is missing. Put it in .env (see .env.example).`,
        { status: 401 },
      );
    }
    this.#keys = [...new Set(keys)];
    this.#baseUrl = (options.baseUrl ?? this.provider.baseUrl).replace(/\/+$/, "");
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#clock = options.clock ?? realClock;
    this.#maxRetries = options.maxRetries ?? 6;
    this.#maxWaitMs = options.maxWaitMs ?? 15 * 60_000;
    this.#max429 = options.max429Retries ?? 16;
    this.#timeoutMs = options.requestTimeoutMs ?? 90_000;
    this.#userAgent = options.userAgent ?? "system2-rl/0.1";
    this.#onWait = options.onWait;
  }

  get keyCount(): number {
    return this.#keys.length;
  }

  /** The limiter for a model on a key (created on first use from the registry's free-tier limits). */
  limiter(model: string, keyIndex = 0): RateLimiter {
    const id = `${model}\u0000${keyIndex}`;
    let limiter = this.#limiters.get(id);
    if (!limiter) {
      limiter = new RateLimiter(modelProfile(model).limits, this.#clock);
      this.#limiters.set(id, limiter);
    }
    return limiter;
  }

  async complete(req: ChatRequest, options: { signal?: AbortSignal } = {}): Promise<ChatResponse> {
    const body = JSON.stringify(toWireBody(req, this.provider));
    const inputEstimate =
      estimateTokens(req.messages.map((m) => m.content).join("\n")) + 8 * req.messages.length;
    let failures = 0;
    let limited = 0;

    for (;;) {
      // Pick the key that can start soonest.
      let keyIndex = 0;
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < this.#keys.length; i++) {
        const l = this.limiter(req.model, i);
        const w = l.waitTime({
          input: inputEstimate,
          output: Math.min(req.maxTokens ?? 2048, Math.max(64, l.typicalOutput)),
        });
        if (w < best) {
          best = w;
          keyIndex = i;
        }
      }
      const limiter = this.limiter(req.model, keyIndex);
      const outputEstimate = Math.min(req.maxTokens ?? 2048, Math.max(64, limiter.typicalOutput));
      // Queueing is normal; a quota or server pause longer than maxWaitMs means: stop and resume later.
      const hard = Math.min(
        ...Array.from({ length: this.#keys.length }, (_, i) =>
          this.limiter(req.model, i).hardWait({ input: inputEstimate, output: outputEstimate }),
        ),
      );
      if (hard > this.#maxWaitMs) {
        throw new QuotaExhaustedError(
          `${req.model}: every key is out of quota for about ${Math.round(hard / 60_000)} minutes`,
          `${Math.round(hard / 1000)}s`,
        );
      }
      if (best > 1000) this.#onWait?.({ model: req.model, ms: best, reason: "rate limit window" });
      const ticket = await limiter.acquire(
        { input: inputEstimate, output: outputEstimate },
        options.signal,
      );
      const started = this.#clock.now();
      const timeout = AbortSignal.timeout(this.#timeoutMs);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      let res: Response;
      let raw = "";
      let data: WireResponse | null = null;
      try {
        res = await this.#fetch(`${this.#baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.#keys[keyIndex] as string}`,
            "content-type": "application/json",
            accept: "application/json",
            "user-agent": this.#userAgent,
          },
          body,
          signal,
        });
        // Read the body under the same deadline; a stalled body is as bad as a stalled request.
        if (res.ok) data = (await res.json()) as WireResponse;
        else raw = await res.text();
      } catch (err) {
        limiter.cancel(ticket);
        if (options.signal?.aborted) throw err;
        if (++failures > this.#maxRetries) {
          const what = timeout.aborted
            ? `no answer within ${Math.round(this.#timeoutMs / 1000)}s`
            : String(err);
          throw new ProviderError(
            `Network error calling ${req.model} on ${this.provider.label}: ${what}`,
            { retryable: true, cause: err },
          );
        }
        if (timeout.aborted)
          this.#onWait?.({
            model: req.model,
            ms: 0,
            reason: `no answer within ${Math.round(this.#timeoutMs / 1000)}s, retrying`,
          });
        await this.#backoff(failures, req.model, options.signal);
        continue;
      }
      limiter.observeHeaders(res.headers);

      if (data) {
        const response = this.#fromWire(data, req, this.#clock.now() - started);
        limiter.settle(ticket, {
          input: response.usage.inputTokens,
          output: response.usage.outputTokens,
        });
        return response;
      }

      const parsed = parseError(raw);
      const message = parsed.error?.message ?? raw.slice(0, 400);

      if (res.status === 429) {
        limiter.cancel(ticket);
        const info = parseRateLimitMessage(`${message} ${raw.slice(0, 2000)}`);
        const retryAfter = Number(res.headers.get("retry-after"));
        const hinted =
          info.waitMs ?? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null);
        if ((hinted !== null && hinted > this.#maxWaitMs) || ++limited > this.#max429) {
          throw new QuotaExhaustedError(
            `${req.model}: ${message}`,
            hinted !== null ? `${Math.round(hinted / 1000)}s` : null,
          );
        }
        // The limiter slows this key down and pauses it; the next loop iteration
        // waits for its new slot, or uses another key that is free.
        limiter.onRateLimited({ ...info, waitMs: hinted });
        this.#onWait?.({
          model: req.model,
          ms: hinted ?? 0,
          reason: info.kind ? `${info.kind} limit` : "429, slowing down",
        });
        continue;
      }

      if (res.status === 400 && parsed.error?.code === "json_validate_failed") {
        // The model produced text that is not valid JSON. Return it so the lenient parser can try.
        const text = parsed.error.failed_generation ?? "";
        const usage = {
          inputTokens: inputEstimate,
          cachedInputTokens: 0,
          outputTokens: estimateTokens(text),
          reasoningTokens: 0,
        };
        limiter.settle(ticket, { input: usage.inputTokens, output: usage.outputTokens });
        return {
          text,
          usage,
          model: req.model,
          finishReason: "json_invalid",
          latencyMs: this.#clock.now() - started,
          cached: false,
        };
      }

      limiter.cancel(ticket);
      if ((res.status >= 500 || res.status === 408) && ++failures <= this.#maxRetries) {
        await this.#backoff(failures, req.model, options.signal);
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        throw new ProviderError(
          `The ${this.provider.label} key was rejected (${res.status}). Check ${this.provider.keyEnv.join(" / ")}.`,
          { status: res.status },
        );
      }
      throw new ProviderError(
        `${req.model} on ${this.provider.label} returned ${res.status}: ${message}`,
        {
          status: res.status,
          retryable: res.status >= 500,
          code: typeof parsed.error?.code === "string" ? parsed.error.code : null,
          failedGeneration: parsed.error?.failed_generation ?? null,
        },
      );
    }
  }

  #fromWire(data: WireResponse, req: ChatRequest, latencyMs: number): ChatResponse {
    const choice = data.choices?.[0];
    const usage = data.usage ?? {};
    const reasoning = choice?.message?.reasoning ?? choice?.message?.reasoning_content ?? undefined;
    return {
      text: choice?.message?.content ?? "",
      ...(reasoning ? { reasoning } : {}),
      usage: {
        inputTokens: usage.prompt_tokens ?? 0,
        cachedInputTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
        outputTokens: usage.completion_tokens ?? 0,
        reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
      },
      model: data.model ?? req.model,
      finishReason: choice?.finish_reason ?? "unknown",
      latencyMs,
      cached: false,
      ...(data.id ? { requestId: data.id } : {}),
    };
  }

  async #backoff(attempt: number, model: string, signal?: AbortSignal): Promise<void> {
    const ms = Math.min(30_000, 1000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 400);
    this.#onWait?.({ model, ms, reason: "transient error" });
    await this.#clock.sleep(ms, signal);
  }
}

/** The Groq flavor, kept as its own name for readability at call sites. */
export class GroqClient extends OpenAICompatClient {
  constructor(options: GroqClientOptions) {
    super({ ...options, provider: PROVIDERS.groq });
  }
}

/**
 * Routes each request to the provider that serves its model. Providers
 * without a key are skipped; asking for one of their models gives a clear
 * error instead of a network failure.
 */
export class RouterClient implements ChatClient {
  readonly #clients = new Map<ProviderId, OpenAICompatClient>();

  constructor(
    env: Record<string, string | undefined>,
    options: Omit<CompatClientOptions, "provider" | "apiKey" | "apiKeys"> = {},
  ) {
    for (const provider of Object.values(PROVIDERS)) {
      const keys = providerKeys(provider, env);
      if (keys.length > 0)
        this.#clients.set(
          provider.id,
          new OpenAICompatClient({ ...options, provider, apiKeys: keys }),
        );
    }
  }

  providers(): ProviderId[] {
    return [...this.#clients.keys()];
  }

  clientFor(model: string): OpenAICompatClient {
    const provider = modelProfile(model).provider;
    const client = this.#clients.get(provider);
    if (!client)
      throw new ProviderError(
        `No key for ${PROVIDERS[provider].label} (needed for ${model}). Set ${PROVIDERS[provider].keyEnv.join(" or ")} in .env.`,
        { status: 401 },
      );
    return client;
  }

  async complete(
    request: ChatRequest,
    options: { signal?: AbortSignal } = {},
  ): Promise<ChatResponse> {
    return this.clientFor(request.model).complete(request, options);
  }
}
