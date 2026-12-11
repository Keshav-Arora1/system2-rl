/**
 * The model proxy behind the web app's live mode. Runs unchanged on a
 * Cloudflare Worker (apps/worker) and in `pnpm s2rl serve` (Node), because
 * it only uses web-standard Request, Response and fetch.
 *
 * It protects a free-tier key from a crowd: a model allowlist, size caps,
 * a per-visitor rate limit and a daily cap on server-key calls. Visitors can
 * bring their own key (header `x-groq-key`); it is used for that request
 * only and never stored or logged.
 */
import { OpenAICompatClient, RouterClient } from "./groq.ts";
import type { Clock } from "./limiter.ts";
import { modelProfile } from "./models.ts";
import { PROVIDERS, providerKeys } from "./providers.ts";
import {
  QuotaExhaustedError,
  ProviderError,
  type ChatMessage,
  type ChatRequest,
  type ReasoningEffort,
} from "./types.ts";

export interface ProxyConfig {
  /** Server-side Groq key (kept for older configs); prefer `keys`. */
  apiKey?: string;
  /** Server-side keys by env var name, e.g. { NVIDIA_API_KEY: "..." }. */
  keys?: Record<string, string | undefined>;
  allowModels: string[];
  maxOutputTokens: number;
  maxInputChars: number;
  /** Server-key requests one visitor may make per minute. */
  perClientPerMinute: number;
  /** Server-key requests allowed per UTC day, across all visitors. */
  dailyServerCalls: number;
}

export const DEFAULT_PROXY_CONFIG: Omit<ProxyConfig, "apiKey" | "keys"> = {
  // Small models only on the public proxy.
  allowModels: ["nvidia/nemotron-3.5-bolt-e4b", "allam-2-7b"],
  maxOutputTokens: 2048,
  maxInputChars: 24_000,
  perClientPerMinute: 20,
  dailyServerCalls: 600,
};

const EFFORTS: ReasoningEffort[] = ["none", "low", "medium", "high", "default"];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export function validateChatRequest(raw: unknown, config: ProxyConfig): ChatRequest | string {
  if (!raw || typeof raw !== "object") return 'Send {"request": {...}}.';
  const r = raw as Record<string, unknown>;
  if (typeof r["model"] !== "string" || !config.allowModels.includes(r["model"])) {
    return `Model not allowed. Allowed: ${config.allowModels.join(", ")}.`;
  }
  if (!Array.isArray(r["messages"]) || r["messages"].length === 0 || r["messages"].length > 24)
    return "messages must be a list of 1 to 24 items.";
  let chars = 0;
  const messages: ChatMessage[] = [];
  for (const m of r["messages"] as unknown[]) {
    const msg = m as Record<string, unknown>;
    if (
      !msg ||
      !["system", "user", "assistant"].includes(String(msg["role"])) ||
      typeof msg["content"] !== "string"
    )
      return "Each message needs a role and string content.";
    chars += (msg["content"] as string).length;
    messages.push({ role: msg["role"] as ChatMessage["role"], content: msg["content"] as string });
  }
  if (chars > config.maxInputChars)
    return `Messages are too long (${chars} characters; the limit is ${config.maxInputChars}).`;
  const out: ChatRequest = {
    model: r["model"] as string,
    messages,
    maxTokens: Math.min(
      config.maxOutputTokens,
      Number(r["maxTokens"] ?? config.maxOutputTokens) || config.maxOutputTokens,
    ),
  };
  if (typeof r["temperature"] === "number")
    out.temperature = Math.max(0, Math.min(2, r["temperature"]));
  if (typeof r["topP"] === "number") out.topP = Math.max(0, Math.min(1, r["topP"]));
  if (
    typeof r["reasoningEffort"] === "string" &&
    EFFORTS.includes(r["reasoningEffort"] as ReasoningEffort)
  )
    out.reasoningEffort = r["reasoningEffort"] as ReasoningEffort;
  if (r["reasoningFormat"] === "hidden" || r["reasoningFormat"] === "parsed")
    out.reasoningFormat = r["reasoningFormat"];
  if (typeof r["json"] === "boolean") out.json = r["json"];
  return out;
}

export class ChatProxy {
  readonly #config: ProxyConfig;
  readonly #fetch: typeof globalThis.fetch | undefined;
  readonly #clock: Clock | undefined;
  readonly #now: () => number;
  readonly #recent = new Map<string, number[]>();
  #day = "";
  #dayCount = 0;

  constructor(
    config: ProxyConfig,
    deps: { fetch?: typeof globalThis.fetch; now?: () => number; clock?: Clock } = {},
  ) {
    this.#config = config;
    this.#fetch = deps.fetch;
    this.#clock = deps.clock;
    this.#now = deps.now ?? (() => Date.now());
  }

  async handle(request: Request, clientId: string): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      const providers = this.#serverProviders();
      return json(200, {
        ok: true,
        models: this.#config.allowModels,
        serverKey: providers.length > 0,
        providers,
        limits: {
          perClientPerMinute: this.#config.perClientPerMinute,
          dailyServerCalls: this.#config.dailyServerCalls,
        },
      });
    }
    if (url.pathname !== "/api/chat") return json(404, { error: "Not found." });
    if (request.method !== "POST") return json(405, { error: "Use POST." });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json(400, { error: "The body is not valid JSON." });
    }
    const chat = validateChatRequest((body as { request?: unknown } | null)?.request, this.#config);
    if (typeof chat === "string") return json(400, { error: chat });

    const provider = PROVIDERS[modelProfile(chat.model).provider];
    const visitorKey = (
      request.headers.get("x-api-key") ?? request.headers.get("x-groq-key")
    )?.trim();
    if (visitorKey && !/^[A-Za-z0-9_-]{20,200}$/.test(visitorKey))
      return json(400, { error: "That does not look like an API key." });

    let client: { complete: OpenAICompatClient["complete"] };
    if (visitorKey) {
      client = new OpenAICompatClient({
        provider,
        apiKey: visitorKey,
        maxWaitMs: 20_000,
        ...(this.#fetch ? { fetch: this.#fetch } : {}),
        ...(this.#clock ? { clock: this.#clock } : {}),
      });
    } else {
      const router = this.#newRouter();
      if (!router.providers().includes(provider.id)) {
        return json(401, {
          error: `This site has no ${provider.label} key. Paste your own key to run live searches with ${chat.model}.`,
        });
      }
      const limited = this.#rateLimit(clientId);
      if (limited) return json(429, { error: limited });
      client = router;
    }

    try {
      const response = await client.complete(chat, { signal: request.signal });
      return json(200, response);
    } catch (err) {
      if (err instanceof QuotaExhaustedError)
        return json(429, {
          error:
            "The model's free-tier quota is used up for now. Try again later or use your own key.",
        });
      if (err instanceof ProviderError)
        return json(err.status && err.status >= 400 && err.status < 600 ? err.status : 502, {
          error: err.message,
        });
      return json(502, { error: "The model provider could not be reached." });
    }
  }

  #serverEnv(): Record<string, string | undefined> {
    return {
      ...(this.#config.apiKey ? { GROQ_API_KEY: this.#config.apiKey } : {}),
      ...this.#config.keys,
    };
  }

  #serverProviders(): string[] {
    const env = this.#serverEnv();
    return Object.values(PROVIDERS)
      .filter((p) => providerKeys(p, env).length > 0)
      .map((p) => p.id);
  }

  /**
   * A fresh client per request. On Cloudflare Workers a promise or timer from
   * one request must not resolve another request's work, so no pacing state
   * is shared across requests; the per-visitor and daily caps above still are.
   */
  #newRouter(): RouterClient {
    return new RouterClient(this.#serverEnv(), {
      maxWaitMs: 20_000,
      requestTimeoutMs: 25_000,
      ...(this.#fetch ? { fetch: this.#fetch } : {}),
      ...(this.#clock ? { clock: this.#clock } : {}),
    });
  }

  #rateLimit(clientId: string): string | null {
    const now = this.#now();
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== this.#day) {
      this.#day = day;
      this.#dayCount = 0;
    }
    if (this.#dayCount >= this.#config.dailyServerCalls)
      return "The shared daily budget for live runs is used up. Use your own Groq key, or watch the recorded runs.";
    const recent = (this.#recent.get(clientId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= this.#config.perClientPerMinute)
      return "Too many live requests from you in the last minute. Wait a moment.";
    recent.push(now);
    this.#recent.set(clientId, recent);
    if (this.#recent.size > 5000) this.#recent.clear();
    this.#dayCount++;
    return null;
  }
}
