import type { ModelUsage } from "@s2rl/engine";
import { costUsd } from "./models.ts";
import type { ChatResponse } from "./types.ts";

/** Convert one chat response into the engine's usage record (cost at list price). */
export function usageOf(model: string, response: ChatResponse): ModelUsage {
  return {
    calls: 1,
    inputTokens: response.usage.inputTokens,
    cachedInputTokens: response.usage.cachedInputTokens,
    outputTokens: response.usage.outputTokens,
    reasoningTokens: response.usage.reasoningTokens,
    costUsd: costUsd(model, response.usage),
    latencyMs: response.latencyMs,
    cacheHits: response.cached ? 1 : 0,
  };
}
