import { DOMAINS, forkBench, type ForkBenchResult } from "@s2rl/domains";
import type { DomainSpec } from "@s2rl/engine";
import { useState } from "react";
import { browserEngine } from "../engine/browser.ts";

export function Lab() {
  const [domain, setDomain] = useState("blocks");
  const [level, setLevel] = useState(4);
  const [k, setK] = useState(5);
  const [results, setResults] = useState<ForkBenchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const spec = DOMAINS[domain] as unknown as DomainSpec<unknown>;

  const run = async () => {
    setBusy(true);
    try {
      const engine = await browserEngine();
      // Yield so the busy state paints before the synchronous benchmark runs.
      await new Promise((r) => setTimeout(r, 20));
      setResults((r) => [forkBench(engine, { domain, level, k, rounds: 25 }), ...r].slice(0, 8));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack-3">
      <div className="lede">
        <h1>Fork lab</h1>
        <p>
          Measure, in this browser tab, how long Relate takes to judge K candidate moves. Bad moves
          are rejected by a precondition query in the parent world and cost no fork. Each move that
          passes runs in an isolated copy: on WebAssembly the parent database is reused and its
          changed parts are restored after each try. Numbers depend on your machine.
        </p>
      </div>
      <section className="panel">
        <div className="body stack-3">
          <div className="controls">
            <label className="field">
              World
              <select value={domain} onChange={(e) => setDomain(e.target.value)}>
                {Object.keys(DOMAINS).map((d) => (
                  <option key={d} value={d}>
                    {(DOMAINS[d] as unknown as DomainSpec<unknown>).title}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Level
              <select value={level} onChange={(e) => setLevel(Number(e.target.value))}>
                {spec.levels.map((l) => (
                  <option key={l.level} value={l.level}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Candidates (K)
              <select value={k} onChange={(e) => setK(Number(e.target.value))}>
                {[1, 3, 5, 8].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <button
              className="btn primary"
              type="button"
              onClick={run}
              disabled={busy}
              aria-busy={busy}
            >
              {busy ? "Measuring…" : "Measure"}
            </button>
          </div>
          {results.length > 0 ? (
            <table className="data">
              <thead>
                <tr>
                  <th>World</th>
                  <th className="n">Graph</th>
                  <th className="n">K</th>
                  <th className="n">All K, median</th>
                  <th className="n">All K, p90</th>
                  <th className="n">One fork</th>
                  <th className="n">Malformed move rejected in</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => (
                  <tr key={i}>
                    <td>
                      {r.domain} L{r.level} ({r.backend})
                    </td>
                    <td className="n">
                      {r.nodes} nodes, {r.rels} rels
                    </td>
                    <td className="n">{r.k}</td>
                    <td className="n">{r.p50Ms.toFixed(1)} ms</td>
                    <td className="n">{r.p90Ms.toFixed(1)} ms</td>
                    <td className="n">{r.perForkMs.toFixed(2)} ms</td>
                    <td className="n">{(r.perRejectMs * 1000).toFixed(0)} µs</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="note">Press Measure to run 25 rounds here.</p>
          )}
        </div>
      </section>
    </div>
  );
}
