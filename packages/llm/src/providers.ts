/**
 * Model providers. All three speak the OpenAI chat-completions wire format;
 * they differ in base URL, how thinking is switched, which max-tokens field
 * they accept, and which keys they use. Add a provider here and nowhere else.
 */
export type ProviderId = "groq" | "nim" | "google";

export interface ProviderSpec {
  id: ProviderId;
  label: string;
  baseUrl: string;
  /** Environment variables holding keys. Several keys are rotated (each has its own limits). */
  keyEnv: string[];
  maxTokensField: "max_tokens" | "max_completion_tokens";
  /** How `reasoningEffort` is sent: Groq/Google use `reasoning_effort`; NIM chat templates use `enable_thinking`. */
  thinking: "reasoning_effort" | "chat_template_kwargs" | "none";
  /** Whether the provider can enforce JSON output reliably for our use. */
  json: boolean;
}

export const PROVIDERS: Record<ProviderId, ProviderSpec> = {
  groq: {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyEnv: ["GROQ_API_KEY"],
    maxTokensField: "max_completion_tokens",
    thinking: "reasoning_effort",
    json: true,
  },
  nim: {
    id: "nim",
    label: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    keyEnv: ["NVIDIA_API_KEY", "NVIDIA_API_KEY_2"],
    maxTokensField: "max_tokens",
    thinking: "chat_template_kwargs",
    json: false,
  },
  google: {
    id: "google",
    label: "Google AI Studio",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyEnv: ["GOOGLE_API_KEY"],
    maxTokensField: "max_tokens",
    thinking: "reasoning_effort",
    json: false,
  },
};

/** Keys for a provider from an env-like record, skipping empty ones. */
export function providerKeys(
  provider: ProviderSpec,
  env: Record<string, string | undefined>,
): string[] {
  return provider.keyEnv.map((name) => env[name]?.trim() ?? "").filter((k) => k.length >= 10);
}
