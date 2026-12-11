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
 * Chat client for live mode: posts to the same-origin proxy (the Cloudflare
 * Worker, or `pnpm s2rl serve` locally). A key typed by the visitor is sent
 * per request and never stored by the proxy.
 */
export class ProxyChatClient implements ChatClient {
  readonly #key: string | null;
  constructor(key: string | null) {
    this.#key = key;
  }
  async complete(
    request: ChatRequest,
    options: { signal?: AbortSignal } = {},
  ): Promise<ChatResponse> {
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
}

export async function proxyAvailable(): Promise<boolean> {
  try {
    const res = await fetch("/api/health");
    return res.ok;
  } catch {
    return false;
  }
}
