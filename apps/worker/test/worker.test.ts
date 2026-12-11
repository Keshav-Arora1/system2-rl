import { afterEach, describe, expect, it } from "vitest";
import worker, { resetForTests, type Env } from "../src/index.ts";

const assets: Env["ASSETS"] = {
  fetch: async (req) => new Response(`asset:${new URL(req.url).pathname}`),
};

afterEach(() => resetForTests());

describe("worker", () => {
  it("serves static assets for non-API paths", async () => {
    const res = await worker.fetch(new Request("https://s2rl.example/index.html"), {
      ASSETS: assets,
    });
    expect(await res.text()).toBe("asset:/index.html");
  });

  it("answers health and refuses live calls when there is no key", async () => {
    const health = await worker.fetch(new Request("https://s2rl.example/api/health"), {
      ASSETS: assets,
    });
    expect(((await health.json()) as { serverKey: boolean }).serverKey).toBe(false);
    const chat = await worker.fetch(
      new Request("https://s2rl.example/api/chat", {
        method: "POST",
        body: JSON.stringify({
          request: {
            model: "nvidia/nemotron-3.5-bolt-e4b",
            messages: [{ role: "user", content: "hi" }],
          },
        }),
      }),
      { ASSETS: assets },
    );
    expect(chat.status).toBe(401);
  });

  it("reads its limits from environment variables", async () => {
    const env: Env = { ASSETS: assets, DAILY_SERVER_CALLS: "7", PER_CLIENT_PER_MINUTE: "3" };
    const health = await worker.fetch(new Request("https://s2rl.example/api/health"), env);
    expect(
      ((await health.json()) as { limits: { dailyServerCalls: number } }).limits.dailyServerCalls,
    ).toBe(7);
  });
});
