/**
 * Relate in the browser. The same engine, rules and search as the CLI run
 * here on Relate's WebAssembly build: plan judging, skill replays and the
 * fork lab need no server at all. Live model calls go through /api/chat.
 */
import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url";
import { getDomain } from "@s2rl/domains";
import { SkillMemory, WorldRuntime, type DomainSpec } from "@s2rl/engine";
import type { ChatClient, ChatRequest, ChatResponse } from "@s2rl/llm";
import { loadBrowserEngine, type GraphEngine } from "@s2rl/relate/browser";

let enginePromise: Promise<GraphEngine> | null = null;

export function browserEngine(): Promise<GraphEngine> {
  enginePromise ??= loadBrowserEngine(wasmUrl);
  return enginePromise;
}

const runtimes = new Map<string, WorldRuntime>();

export async function runtimeFor(domainId: string): Promise<WorldRuntime> {
  const engine = await browserEngine();
  let runtime = runtimes.get(domainId);
  if (!runtime) {
    runtime = new WorldRuntime(engine, getDomain(domainId) as DomainSpec<unknown>);
    runtimes.set(domainId, runtime);
  }
  return runtime;
}

let memory: SkillMemory | null = null;

/** One skill graph per browser tab (in memory; export it from the Memory view). */
export async function tabMemory(): Promise<SkillMemory> {
  if (!memory) memory = new SkillMemory((await browserEngine()).openMemory());
  return memory;
}

export async function resetTabMemory(): Promise<void> {
  memory?.clear();
}

/**
 * Chat client for live mode: posts to the same-origin proxy (Cloudflare
 * Worker or `pnpm s2rl serve`) when reachable, and automatically falls back
 * to direct browser HTTPS calls for CORS-enabled BYOK providers (Groq `gsk_`,
 * Google AI Studio `AIza`, OpenRouter `sk-or-`) on static hosts like GitHub Pages.
 */
export function detectDirectProvider(key: string | null | undefined): "groq" | "gemini" | "openrouter" | null {
  const k = (key ?? "").trim();
  if (k.startsWith("gsk_")) return "groq";
  if (k.startsWith("AIza")) return "gemini";
  if (k.startsWith("sk-or-")) return "openrouter";
  return null;
}

export class ProxyChatClient implements ChatClient {
  readonly #key: string | null;
  readonly #allowDirect: boolean;
  constructor(key: string | null, allowDirect = false) {
    this.#key = key ? key.trim() : null;
    this.#allowDirect = allowDirect;
  }
  async complete(
    request: ChatRequest,
    options: { signal?: AbortSignal } = {},
  ): Promise<ChatResponse> {
    if (this.#allowDirect) {
      return this.#completeDirect(request, options.signal);
    }
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.#key ? { "x-api-key": this.#key } : {}),
      },
      body: JSON.stringify({ request }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const body = (await res.json()) as ChatResponse | { error: string };
    if (!res.ok || "error" in body)
      throw new Error("error" in body ? body.error : `proxy returned ${res.status}`);
    return body;
  }

  async #completeDirect(request: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    const prov = detectDirectProvider(this.#key);
    if (!prov || !this.#key) {
      throw new Error(
        "Static hosting supports direct browser BYOK for Groq (gsk_…), Gemini (AIza…), or OpenRouter (sk-or-…). NVIDIA NIM requires /api/chat via `pnpm s2rl serve` or Cloudflare Worker.",
      );
    }
    const t0 = performance.now();
    if (prov === "gemini") {
      const model = request.model.startsWith("gemini") ? request.model : "gemini-2.5-flash";
      const sys = request.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const contents = request.messages
        .filter((m) => m.role !== "system")
        .map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        }));
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.#key)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
          contents,
          generationConfig: {
            temperature: request.temperature ?? 0,
            maxOutputTokens: request.maxTokens ?? 512,
            ...(request.json ? { responseMimeType: "application/json" } : {}),
          },
        }),
        ...(signal ? { signal } : {}),
      });
      const raw = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        error?: { message?: string };
      };
      if (!res.ok || raw.error) throw new Error(raw.error?.message ?? `Gemini HTTP ${res.status}`);
      const text = raw.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      return {
        text,
        usage: {
          inputTokens: raw.usageMetadata?.promptTokenCount ?? 0,
          cachedInputTokens: 0,
          outputTokens: raw.usageMetadata?.candidatesTokenCount ?? 0,
          reasoningTokens: 0,
        },
        model,
        finishReason: raw.candidates?.[0]?.finishReason ?? "stop",
        latencyMs: Math.round(performance.now() - t0),
        cached: false,
      };
    }

    const endpoint =
      prov === "groq"
        ? "https://api.groq.com/openai/v1/chat/completions"
        : "https://openrouter.ai/api/v1/chat/completions";
    const model =
      prov === "groq"
        ? request.model.includes("nvidia/") || request.model.startsWith("gemini")
          ? "llama-3.1-8b-instant"
          : request.model
        : request.model.startsWith("nvidia/")
          ? "nvidia/nemotron-nano-9b-v2:free"
          : request.model;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.#key}`,
      },
      body: JSON.stringify({
        model,
        messages: request.messages,
        temperature: request.temperature ?? 0,
        max_tokens: request.maxTokens ?? 512,
        ...(request.json ? { response_format: { type: "json_object" } } : {}),
      }),
      ...(signal ? { signal } : {}),
    });
    const raw = (await res.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string };
    };
    if (!res.ok || raw.error) throw new Error(raw.error?.message ?? `${prov} HTTP ${res.status}`);
    return {
      text: raw.choices?.[0]?.message?.content ?? "",
      usage: {
        inputTokens: raw.usage?.prompt_tokens ?? 0,
        cachedInputTokens: 0,
        outputTokens: raw.usage?.completion_tokens ?? 0,
        reasoningTokens: 0,
      },
      model,
      finishReason: raw.choices?.[0]?.finish_reason ?? "stop",
      latencyMs: Math.round(performance.now() - t0),
      cached: false,
    };
  }
}

export async function proxyAvailable(): Promise<boolean> {
  try {
    const res = await fetch("/api/health");
    return res.ok;
  } catch {
    return false;
  }
}
