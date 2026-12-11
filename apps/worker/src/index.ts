/**
 * Cloudflare Worker entry. Static files come from the ASSETS binding (the
 * built web app); /api/* goes to the shared model proxy. Limits are kept
 * per isolate (best effort on the free plan); the daily cap protects the
 * key even if many isolates run, because Groq's own quota stops at its limit.
 */
import { ChatProxy, DEFAULT_PROXY_CONFIG } from "@s2rl/llm/proxy";

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  GROQ_API_KEY?: string;
  NVIDIA_API_KEY?: string;
  NVIDIA_API_KEY_2?: string;
  GOOGLE_API_KEY?: string;
  DAILY_SERVER_CALLS?: string;
  PER_CLIENT_PER_MINUTE?: string;
}

let proxy: ChatProxy | null = null;

function proxyFor(env: Env): ChatProxy {
  proxy ??= new ChatProxy({
    ...DEFAULT_PROXY_CONFIG,
    keys: {
      GROQ_API_KEY: env.GROQ_API_KEY,
      NVIDIA_API_KEY: env.NVIDIA_API_KEY,
      NVIDIA_API_KEY_2: env.NVIDIA_API_KEY_2,
      GOOGLE_API_KEY: env.GOOGLE_API_KEY,
    },
    dailyServerCalls: Number(env.DAILY_SERVER_CALLS ?? DEFAULT_PROXY_CONFIG.dailyServerCalls),
    perClientPerMinute: Number(
      env.PER_CLIENT_PER_MINUTE ?? DEFAULT_PROXY_CONFIG.perClientPerMinute,
    ),
  });
  return proxy;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const client = request.headers.get("cf-connecting-ip") ?? "anonymous";
      return proxyFor(env).handle(request, client);
    }
    return env.ASSETS.fetch(request);
  },
};

/** For tests: forget the cached proxy (and its counters). */
export function resetForTests(): void {
  proxy = null;
}
