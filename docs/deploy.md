# Deploying to Cloudflare Workers (free plan)

The site is a static React app plus one Worker that serves it and proxies model calls. The search and Relate run in the visitor's browser, so the Worker only forwards requests. That keeps it inside the free plan (100,000 requests a day, 10 ms CPU per request; waiting on the network is not CPU time).

## Steps

```bash
pnpm install
pnpm web:build                           # builds apps/web/dist (published data is committed)
cd apps/worker
npx wrangler login                       # or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
npx wrangler deploy
npx wrangler secret put NVIDIA_API_KEY   # optional: lets visitors run live searches on your key
```

An API token needs the permissions of Cloudflare's "Edit Cloudflare Workers" template (Workers Scripts: Edit, Account Settings: Read, Memberships: Read). A token that can only list Workers fails with "No access to the specified resource". The account also needs a workers.dev subdomain, which the Workers page of the dashboard sets up on first visit.

To publish new results first: `pnpm s2rl bench publish --run ladder --order slm-frontier,slm-solo,slm-solo-fast,moe-frontier,moe-solo,ctrl-heuristic,ctrl-goal,ctrl-random`.

Without any secret the site still works: every recorded run replays in the browser, and the Live page asks visitors to paste their own key (sent per request, never stored).

## Limits on the shared key

The proxy defaults to 600 server-key calls a day and 20 per visitor per minute (`DAILY_SERVER_CALLS` and `PER_CLIENT_PER_MINUTE` override them as Worker variables). It only accepts the small models in `DEFAULT_PROXY_CONFIG.allowModels` (Nemotron 3.5 Bolt E4B and ALLaM-2-7B), caps output at 2,048 tokens and input at 24,000 characters, and builds a fresh client per request so no state leaks between requests.

## Files

| Path | What |
|---|---|
| `apps/worker/src/index.ts` | the Worker: `/api/*` to the proxy, everything else to static assets |
| `packages/llm/src/proxy.ts` | the proxy (also used by `pnpm s2rl serve`) |
| `apps/worker/wrangler.toml` | name, assets folder, limits |
