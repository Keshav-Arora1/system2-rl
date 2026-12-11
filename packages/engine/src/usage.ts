/** Token and cost accounting shared by proposers, planners and reports. */

export interface ModelUsage {
  /** Model requests made (cassette hits included). */
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Hidden "thinking" tokens; already included in outputTokens. */
  reasoningTokens: number;
  /** Cost at the provider's list prices, in US dollars. */
  costUsd: number;
  /** Wall time spent waiting on the model, in milliseconds. */
  latencyMs: number;
  /** Requests answered from the local cassette instead of the API. */
  cacheHits: number;
}

export function emptyUsage(): ModelUsage {
  return {
    calls: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
    latencyMs: 0,
    cacheHits: 0,
  };
}

export function addUsage(into: ModelUsage, more: ModelUsage): ModelUsage {
  into.calls += more.calls;
  into.inputTokens += more.inputTokens;
  into.cachedInputTokens += more.cachedInputTokens;
  into.outputTokens += more.outputTokens;
  into.reasoningTokens += more.reasoningTokens;
  into.costUsd += more.costUsd;
  into.latencyMs += more.latencyMs;
  into.cacheHits += more.cacheHits;
  return into;
}

export function totalTokens(u: ModelUsage): number {
  return u.inputTokens + u.outputTokens;
}
