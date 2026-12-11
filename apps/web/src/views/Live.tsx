/**
 * Live search in the browser: Relate (WebAssembly) and the search run in this
 * tab; only the model calls leave it, through the /api/chat proxy.
 */
import { DOMAINS } from "@s2rl/domains";
import {
  createRng,
  search,
  type DomainSpec,
  type Problem,
  type SearchEvent,
  type SearchResult,
} from "@s2rl/engine";
import { FrontierProposer, LlmProposer, RankProposer, type ReasoningEffort } from "@s2rl/llm";
import { useEffect, useRef, useState } from "react";
import {
  detectDirectProvider,
  proxyAvailable,
  ProxyChatClient,
  runtimeFor,
  tabMemory,
} from "../engine/browser.ts";
import { SearchView } from "./SearchView.tsx";

type Mode = "frontier" | "propose" | "rank";
const PROPOSERS: Array<{
  id: string;
  label: string;
  model: string;
  effort?: ReasoningEffort;
  mode: Mode;
}> = [
  {
    id: "slm-frontier",
    label: "Nemotron Bolt E4B picks from Relate's checked moves",
    model: "nvidia/nemotron-3.5-bolt-e4b",
    effort: "none",
    mode: "frontier",
  },
  {
    id: "slm-propose",
    label: "Nemotron Bolt E4B proposes moves freely",
    model: "nvidia/nemotron-3.5-bolt-e4b",
    effort: "none",
    mode: "propose",
  },
  {
    id: "allam-frontier",
    label: "ALLaM-2-7B / Llama-3.1-8B picks from Relate's checked moves (Groq key)",
    model: "allam-2-7b",
    mode: "frontier",
  },
  {
    id: "gemini-frontier",
    label: "Gemini 2.5 Flash picks from Relate's checked moves (Google AI Studio key)",
    model: "gemini-2.5-flash",
    mode: "frontier",
  },
];

export function Live() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [domain, setDomain] = useState("blocks");
  const [level, setLevel] = useState(3);
  const [seed, setSeed] = useState(7);
  const [proposerId, setProposerId] = useState("slm-frontier");
  const [useMemory, setUseMemory] = useState(true);
  const [key, setKey] = useState(() => sessionStorage.getItem("s2rl.apiKey") ?? "");
  const [events, setEvents] = useState<SearchEvent[]>([]);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const spec = DOMAINS[domain] as unknown as DomainSpec<unknown>;

  useEffect(() => {
    void proxyAvailable().then(setAvailable);
  }, []);

  const directProvider = detectDirectProvider(key);
  const canRun = available !== false || directProvider !== null;

  const start = async () => {
    setEvents([]);
    setResult(null);
    setError(null);
    setRunning(true);
    abort.current = new AbortController();
    try {
      if (key) sessionStorage.setItem("s2rl.apiKey", key);
      const runtime = await runtimeFor(domain);
      const instance = spec.generate(createRng(seed), level);
      const problem: Problem = {
        id: `${domain}-L${level}-s${seed}`,
        domain,
        level,
        seed,
        instance,
      };
      const choice = PROPOSERS.find((p) => p.id === proposerId) ?? PROPOSERS[0]!;
      const client = new ProxyChatClient(key || null, available === false);
      const common = {
        client,
        model: choice.model,
        ...(choice.effort ? { reasoningEffort: choice.effort } : {}),
      };
      const proposer =
        choice.mode === "frontier"
          ? new FrontierProposer({ ...common, maxTokens: 256 })
          : choice.mode === "rank"
            ? new RankProposer(common)
            : new LlmProposer({ ...common, maxTokens: 512 });
      const buffer: SearchEvent[] = [];
      let scheduled = false;
      const r = await search({
        problem,
        runtime,
        proposer,
        config: {
          k: 4,
          beamWidth: 2,
          maxExpansions: 40,
          useSkills: useMemory,
          recordSkills: useMemory,
          seed,
        },
        ...(useMemory ? { skills: await tabMemory() } : {}),
        signal: abort.current.signal,
        onEvent: (e) => {
          buffer.push(e);
          if (!scheduled) {
            scheduled = true;
            requestAnimationFrame(() => {
              scheduled = false;
              setEvents([...buffer]);
            });
          }
        },
      });
      setEvents([...buffer]);
      setResult(r);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="stack-3">
      <div className="lede">
        <h1>Run a search live</h1>
        <p>
          The world, the rules and the search run here, in your browser, on Relate&apos;s
          WebAssembly build. Only model calls go out, through this site&apos;s proxy, and only to
          small models. With your own key (NVIDIA NIM for Nemotron, Groq for ALLaM), calls use your
          quota; the key stays in this tab&apos;s session storage and is sent with each call only.
        </p>
      </div>
      {available === false ? (
        <p className="note">
          {directProvider
            ? `Direct browser BYOK active (${directProvider.toUpperCase()}) — key stays in sessionStorage and calls ${directProvider} directly over HTTPS with zero server needed.`
            : "Static GitHub Pages has no /api/chat server proxy: paste a Groq (gsk_…), Google AI Studio (AIza…), or OpenRouter (sk-or-…) key below to run directly from your browser, or run `pnpm s2rl serve` / deploy `apps/worker` for NVIDIA NIM (nvapi-…)."}
        </p>
      ) : null}
      <section className="panel">
        <div className="body controls">
          <label className="field">
            World
            <select value={domain} onChange={(e) => setDomain(e.target.value)} disabled={running}>
              {Object.keys(DOMAINS).map((d) => (
                <option key={d} value={d}>
                  {(DOMAINS[d] as unknown as DomainSpec<unknown>).title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Level
            <select
              value={level}
              onChange={(e) => setLevel(Number(e.target.value))}
              disabled={running}
            >
              {spec.levels.map((l) => (
                <option key={l.level} value={l.level}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Seed
            <input
              type="text"
              inputMode="numeric"
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value.replace(/\D/g, "")) || 0)}
              disabled={running}
              size={6}
            />
          </label>
          <label className="field">
            Proposer
            <select
              value={proposerId}
              onChange={(e) => setProposerId(e.target.value)}
              disabled={running}
            >
              {PROPOSERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Your API key (optional)
            <input
              type="password"
              autoComplete="off"
              value={key}
              placeholder="gsk_…, AIza…, sk-or-…, or nvapi-…"
              onChange={(e) => setKey(e.target.value)}
              disabled={running}
            />
          </label>
          <label className="row note" style={{ gap: 6 }}>
            <input
              type="checkbox"
              checked={useMemory}
              onChange={(e) => setUseMemory(e.target.checked)}
              disabled={running}
            />
            Use this tab&apos;s skill graph
          </label>
          {running ? (
            <button className="btn" type="button" onClick={() => abort.current?.abort()}>
              Stop
            </button>
          ) : (
            <button
              className="btn primary"
              type="button"
              onClick={start}
              disabled={!canRun}
            >
              Run search
            </button>
          )}
        </div>
      </section>
      {error ? <p style={{ color: "var(--pruned)" }}>{error}</p> : null}
      {result ? (
        <p className="note">
          {result.solved
            ? `Solved in ${result.plan.length} moves`
            : `Stopped: ${result.stopReason}`}{" "}
          with {result.usage.calls} model calls and {result.stats.forks} forks
          {result.source === "skill" ? ", entirely from the skill graph" : ""}.
        </p>
      ) : null}
      {events.length > 0 ? <SearchView domain={domain} events={events} follow={running} /> : null}
    </div>
  );
}
