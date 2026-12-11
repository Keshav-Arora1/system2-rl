/**
 * `s2rl serve`: the web app plus the model proxy on one local port, so the
 * whole thing (recorded runs and live searches) works with a single command.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { ChatProxy, DEFAULT_PROXY_CONFIG } from "@s2rl/llm/proxy";
import { color } from "../format.ts";
import { paths } from "../paths.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json",
};

async function toRequest(req: IncomingMessage, port: number): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  const init: RequestInit = { method: req.method ?? "GET", headers };
  if (req.method === "POST") init.body = Buffer.concat(chunks);
  return new Request(`http://127.0.0.1:${port}${req.url ?? "/"}`, init);
}

export function serveCommand(port: number): void {
  const dist = join(paths.root, "apps", "web", "dist");
  if (!existsSync(join(dist, "index.html"))) {
    console.log(
      color.warn(
        "apps/web/dist is missing; building the web app first is required: pnpm web:build",
      ),
    );
  }
  const proxy = new ChatProxy({
    ...DEFAULT_PROXY_CONFIG,
    keys: { ...process.env },
    dailyServerCalls: 5000,
    perClientPerMinute: 120,
  });
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        const response = await proxy.handle(
          await toRequest(req, port),
          req.socket.remoteAddress ?? "local",
        );
        res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const relative = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
      let file = resolve(dist, `.${relative}`);
      if (!file.startsWith(resolve(dist))) {
        res.writeHead(403).end();
        return;
      }
      if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, "index.html");
      if (!existsSync(file)) {
        res
          .writeHead(404, { "content-type": "text/plain" })
          .end("Build the web app first: pnpm web:build");
        return;
      }
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    })().catch((err: unknown) => {
      res.writeHead(500, { "content-type": "text/plain" }).end(String(err));
    });
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(color.ok(`SYSTEM2-RL on http://127.0.0.1:${port}`));
    const providers = ["GROQ_API_KEY", "NVIDIA_API_KEY", "GOOGLE_API_KEY"]
      .filter((k) => process.env[k])
      .map((k) => k.split("_")[0]?.toLowerCase());
    console.log(
      color.dim(
        `model proxy: keys loaded for ${providers.length ? providers.join(", ") : "no provider (visitors must paste their own)"}`,
      ),
    );
  });
}
