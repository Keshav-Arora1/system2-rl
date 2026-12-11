/**
 * Model registry: which provider serves each model, how to talk to it, its
 * free-tier limits, and its list price when one is published.
 *
 * Prices are US dollars per million tokens from each provider's model page
 * (checked 2026-11-29). Free NIM and AI Studio endpoints publish no price,
 * so those models report tokens and estimated compute instead of dollars.
 * Limits are conservative starting points; the client learns tighter caps
 * from 429 answers. Change which model plays which part in ROLE_DEFAULTS.
 */
import type { ProviderId } from "./providers.ts";
import type { ReasoningEffort } from "./types.ts";

export interface Pricing {
  input: number;
  cachedInput?: number;
  output: number;
}

export interface Limits {
  rpm: number;
  rpd: number;
  tpm: number;
  tpd: number | null;
  /** Output tokens per minute, when the organization has a separate cap. */
  otpm: number | null;
  /** Requests in flight at once, per key. */
  concurrency: number;
}

export interface ModelProfile {
  id: string;
  label: string;
  provider: ProviderId;
  /** Short size description for reports. */
  size: string;
  /** Active parameters in billions (for compute estimates); null when undisclosed. */
  activeParamsB: number | null;
  /** null when the provider has not published a price. */
  pricing: Pricing | null;
  limits: Limits;
  contextWindow: number;
  maxOutput: number;
  /** Accepted `reasoningEffort` values; empty when thinking cannot be controlled. */
  efforts: ReasoningEffort[];
  /** Whether provider-side JSON mode is reliable for this model. */
  jsonMode: boolean;
  recommended: {
    thinking?: { temperature: number; topP: number };
    instruct?: { temperature: number; topP: number };
  };
}

export const PRICES_CHECKED = "2026-11-29";

const NIM_LIMITS: Limits = {
  rpm: 36,
  rpd: 100_000,
  tpm: 1_000_000,
  tpd: null,
  otpm: null,
  concurrency: 8,
};

export const MODELS: Record<string, ModelProfile> = {
  "nvidia/nemotron-3.5-bolt-e4b": {
    id: "nvidia/nemotron-3.5-bolt-e4b",
    label: "Nemotron 3.5 Bolt E4B",
    provider: "nim",
    size: "about 4B effective, small enough for a laptop",
    activeParamsB: 4,
    pricing: null,
    limits: NIM_LIMITS,
    contextWindow: 131_072,
    maxOutput: 8192,
    efforts: ["none", "default"],
    jsonMode: false,
    recommended: {
      thinking: { temperature: 1.0, topP: 0.95 },
      instruct: { temperature: 0.6, topP: 0.95 },
    },
  },
  "nvidia/nemotron-3.5-lightning-30b-a3b": {
    id: "nvidia/nemotron-3.5-lightning-30b-a3b",
    label: "Nemotron 3.5 Lightning 30B-A3B",
    provider: "nim",
    size: "30B MoE, 3B active",
    activeParamsB: 3,
    pricing: null,
    limits: NIM_LIMITS,
    contextWindow: 131_072,
    maxOutput: 8192,
    efforts: ["none", "default"],
    jsonMode: false,
    recommended: {
      thinking: { temperature: 1.0, topP: 0.95 },
      instruct: { temperature: 0.6, topP: 0.95 },
    },
  },
  "allam-2-7b": {
    id: "allam-2-7b",
    label: "ALLaM-2-7B",
    provider: "groq",
    size: "7B dense, 4K context",
    activeParamsB: 7,
    pricing: null,
    limits: { rpm: 30, rpd: 7000, tpm: 6000, tpd: null, otpm: null, concurrency: 4 },
    contextWindow: 4096,
    maxOutput: 4096,
    efforts: [],
    jsonMode: false,
    recommended: { instruct: { temperature: 0.3, topP: 0.9 } },
  },
  "gemini-3.5-flash-lite": {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite",
    provider: "google",
    size: "Google's smallest current Gemini (size undisclosed)",
    activeParamsB: null,
    pricing: null,
    limits: { rpm: 12, rpd: 1000, tpm: 250_000, tpd: null, otpm: null, concurrency: 4 },
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    efforts: ["none", "low", "medium", "high"],
    jsonMode: false,
    recommended: {
      thinking: { temperature: 1.0, topP: 0.95 },
      instruct: { temperature: 0.6, topP: 0.95 },
    },
  },
  "qwen/qwen3.8-27b": {
    id: "qwen/qwen3.8-27b",
    label: "Qwen3.8-27B",
    provider: "groq",
    size: "27B dense, thinking or instruct mode",
    activeParamsB: 27,
    pricing: { input: 0.8, output: 4.0 },
    limits: { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200_000, otpm: 1000, concurrency: 2 },
    contextWindow: 131_072,
    maxOutput: 16_384,
    efforts: ["none", "default", "low", "medium", "high"],
    jsonMode: true,
    recommended: {
      thinking: { temperature: 1.0, topP: 0.95 },
      instruct: { temperature: 0.7, topP: 0.8 },
    },
  },
  "openai/gpt-oss-20b": {
    id: "openai/gpt-oss-20b",
    label: "gpt-oss-20b",
    provider: "groq",
    size: "21B MoE, 3.6B active",
    activeParamsB: 3.6,
    pricing: { input: 0.075, cachedInput: 0.037, output: 0.3 },
    limits: { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200_000, otpm: null, concurrency: 2 },
    contextWindow: 131_072,
    maxOutput: 65_536,
    efforts: ["low", "medium", "high"],
    jsonMode: false,
    recommended: { thinking: { temperature: 1.0, topP: 1.0 } },
  },
  "openai/gpt-oss-120b": {
    id: "openai/gpt-oss-120b",
    label: "gpt-oss-120b",
    provider: "groq",
    size: "117B MoE, 5.1B active",
    activeParamsB: 5.1,
    pricing: { input: 0.15, cachedInput: 0.075, output: 0.6 },
    limits: { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200_000, otpm: null, concurrency: 2 },
    contextWindow: 131_072,
    maxOutput: 65_536,
    efforts: ["low", "medium", "high"],
    jsonMode: false,
    recommended: { thinking: { temperature: 1.0, topP: 1.0 } },
  },
};

/** Which model plays which part. Edit here to swap models everywhere. */
export const ROLE_DEFAULTS = {
  /** The small model of the ladder: arms 1 and 4. */
  slm: "nvidia/nemotron-3.5-bolt-e4b",
  /** A second small model on a different provider. */
  slm2: "allam-2-7b",
  /** Budget MoE (arm 3). */
  moe: "nvidia/nemotron-3.5-lightning-30b-a3b",
  /** Reference baseline from the pilot (27B, thinking on). */
  big: "qwen/qwen3.8-27b",
  /** Earlier cheap proposer on Groq. */
  small: "openai/gpt-oss-20b",
  /** Kept for older runs. */
  tiny: "allam-2-7b",
} as const;

export function modelProfile(id: string): ModelProfile {
  const profile = MODELS[id];
  if (profile) return profile;
  return {
    id,
    label: id,
    provider:
      id.startsWith("gemini") || id.startsWith("gemma")
        ? "google"
        : id.includes("/") && !id.startsWith("openai/") && !id.startsWith("qwen/")
          ? "nim"
          : "groq",
    size: "unknown",
    activeParamsB: null,
    pricing: null,
    limits: { rpm: 20, rpd: 1000, tpm: 6000, tpd: null, otpm: null, concurrency: 2 },
    contextWindow: 8192,
    maxOutput: 4096,
    efforts: [],
    jsonMode: false,
    recommended: {},
  };
}

/** Cost in dollars at list price; 0 when the price is unpublished (reports flag that). */
export function costUsd(
  modelId: string,
  usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number },
): number {
  const pricing = modelProfile(modelId).pricing;
  if (!pricing) return 0;
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
  const fresh = usage.inputTokens - cached;
  const cachedPrice = pricing.cachedInput ?? pricing.input;
  return (
    (fresh * pricing.input + cached * cachedPrice + usage.outputTokens * pricing.output) / 1_000_000
  );
}

/**
 * Estimated inference compute in teraFLOPs: 2 x active parameters x tokens
 * processed. A provider-neutral cost measure for models without a price.
 */
export function computeTflops(modelId: string, tokens: number): number | null {
  const b = modelProfile(modelId).activeParamsB;
  return b === null ? null : (2 * b * 1e9 * tokens) / 1e12;
}
