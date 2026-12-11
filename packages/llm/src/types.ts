/** Provider-neutral chat types. The Groq client speaks the OpenAI wire format. */

export type Role = "system" | "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
}

/** `none` turns thinking off (Qwen instruct mode); the others set thinking depth. */
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "default";

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  /** `hidden` returns only the answer; `parsed` returns thinking in a separate field. */
  reasoningFormat?: "hidden" | "parsed";
  /** Ask for a JSON object (provider-validated). */
  json?: boolean;
  seed?: number;
  /**
   * Distinguishes otherwise identical requests in the cassette, e.g. repeated
   * benchmark trials. Never sent to the provider.
   */
  sample?: number;
  /**
   * The task this request belongs to (a problem id), so two identical tasks in
   * a suite keep separate recordings. Part of the cassette key; never sent to
   * the provider.
   */
  scope?: string;
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

export interface ChatResponse {
  text: string;
  reasoning?: string;
  usage: TokenUsage;
  model: string;
  finishReason: string;
  /** Wall time of the original API call (replays report the recorded value). */
  latencyMs: number;
  /** True when served from the local cassette. */
  cached: boolean;
  requestId?: string;
}

export interface ChatClient {
  complete(request: ChatRequest, options?: { signal?: AbortSignal }): Promise<ChatResponse>;
}

/** Base class for every provider failure, with the classification callers branch on. */
export class ProviderError extends Error {
  readonly status: number | null;
  readonly retryable: boolean;
  readonly code: string | null;
  /** Text the provider generated before rejecting it (e.g. invalid JSON), when available. */
  readonly failedGeneration: string | null;
  constructor(
    message: string,
    options: {
      status?: number | null;
      retryable?: boolean;
      code?: string | null;
      failedGeneration?: string | null;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ProviderError";
    this.status = options.status ?? null;
    this.retryable = options.retryable ?? false;
    this.code = options.code ?? null;
    this.failedGeneration = options.failedGeneration ?? null;
  }
}

/** The daily quota is gone; waiting minutes will not help. Benchmarks stop and resume later. */
export class QuotaExhaustedError extends ProviderError {
  /** Tells the search engine to stop and propagate instead of recording a failed search. */
  readonly fatal = true;
  readonly resetHint: string | null;
  constructor(message: string, resetHint: string | null) {
    super(message, { status: 429, retryable: false, code: "quota_exhausted" });
    this.name = "QuotaExhaustedError";
    this.resetHint = resetHint;
  }
}

/** Replay mode found no recorded answer for a request. */
export class CassetteMissError extends Error {
  readonly fatal = true;
  readonly key: string;
  constructor(key: string, model: string) {
    super(
      `No recorded response for this ${model} request (cassette key ${key.slice(0, 12)}). Re-run with recording enabled.`,
    );
    this.name = "CassetteMissError";
    this.key = key;
  }
}
