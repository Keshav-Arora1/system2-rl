import { useEffect, useState } from "react";
import { SolveRateChart } from "../components/SolveRateChart.tsx";
import { loadRun, type Report, type ReportCell, type RunRecord } from "../data/api.ts";
import { navigate } from "../router.ts";

const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number | null) =>
  x === null || !Number.isFinite(x) ? "n/a" : x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`;

/** Sum the per-world totals of each setup and attach a 95% Wilson interval. */
export function overall(report: Report): Array<{
  setup: string;
  label: string;
  solved: number;
  n: number;
  low: number;
  high: number;
  calls: number;
}> {
  return report.setups
    .map((s) => {
      const cells = report.totals.filter((t) => t.setup === s.id);
      const n = cells.reduce((a, c) => a + c.n, 0);
      const solved = cells.reduce((a, c) => a + c.solved, 0);
      const calls = n ? cells.reduce((a, c) => a + c.meanCalls * c.n, 0) / n : 0;
      const z = 1.96;
      const p = n ? solved / n : 0;
      const d = 1 + (z * z) / n;
      const center = (p + (z * z) / (2 * n)) / d;
      const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
      return {
        setup: s.id,
        label: s.label,
        solved,
        n,
        low: n ? Math.max(0, center - half) : 0,
        high: n ? Math.min(1, center + half) : 1,
        calls,
      };
    })
    .filter((r) => r.n > 0);
}

const OURS = new Set([
  "slm-frontier",
  "slm-frontier-skills",
  "moe-frontier",
  "small-search",
  "small-search-skills",
  "mid-search",
  "small-rank",
]);

/** One plain sentence built from the numbers, never typed by hand. */
export function resultSentence(totals: ReportCell[]): string | null {
  const ladderOurs = totals.find((t) => t.setup === "slm-frontier");
  // The fair baseline is the model at its best alone: thinking on.
  const ladderAlone =
    totals.find((t) => t.setup === "slm-solo") ?? totals.find((t) => t.setup === "slm-solo-fast");
  if (ladderOurs && ladderAlone) {
    // The fair control has the same search budget: every legal move, ranked by the same estimate, no model.
    const control =
      totals.find((t) => t.setup === "ctrl-heuristic") ??
      totals.find((t) => t.setup === "heuristic");
    let sentence = `The same 4B model solved ${ladderAlone.solved} of ${ladderAlone.n} alone (thinking on) and ${ladderOurs.solved} of ${ladderOurs.n} with Relate checking its moves.`;
    if (ladderOurs.meanCalls === 0) {
      sentence +=
        " Every state here has four or fewer legal moves, so the model was never asked: this result comes from the search alone.";
    } else if (control) {
      sentence += ` Relate's search with the same estimate and no model solved ${control.solved} of ${control.n}`;
      sentence += control.solved >= ladderOurs.solved ? ", so the model adds nothing here." : ".";
    }
    return sentence;
  }
  const ours =
    totals.find((t) => t.setup === "small-search") ?? totals.find((t) => t.setup === "mid-search");
  const big = totals.find((t) => t.setup === "big-solo");
  if (!ours || !big) return null;
  const parts = [
    `${ours.label} solved ${ours.solved} of ${ours.n}`,
    `${big.label} solved ${big.solved} of ${big.n}`,
  ];
  let sentence = `${parts.join("; ")}.`;
  if (
    ours.costPerSolve !== null &&
    big.costPerSolve !== null &&
    Number.isFinite(ours.costPerSolve) &&
    Number.isFinite(big.costPerSolve)
  ) {
    sentence += ` Per solved problem: ${usd(ours.costPerSolve)} versus ${usd(big.costPerSolve)} at list price.`;
  }
  return sentence;
}

export function Bench({ runs, params }: { runs: string[]; params: URLSearchParams }) {
  const run = params.get("run") ?? runs[runs.length - 1] ?? null;
  const [data, setData] = useState<{ records: RunRecord[]; report: Report; suite: string } | null>(
    null,
  );
  const [hidden, setHidden] = useState<Set<string>>(
    new Set([
      "big-solo-default",
      "random-legal",
      "heuristic",
      "ctrl-random",
      "slm-solo-fast",
      "moe-frontier",
      "moe-solo",
    ]),
  );

  useEffect(() => {
    if (run) loadRun(run).then(setData, () => setData(null));
  }, [run]);

  if (!run)
    return (
      <p className="note">
        No runs published yet. Run <code>pnpm s2rl bench publish --run &lt;name&gt;</code>.
      </p>
    );
  if (!data) return <p className="note">Loading {run}…</p>;
  const { report } = data;
  const priced = report.totals.some((t) => t.meanCost > 0);

  return (
    <div className="stack-3">
      <div className="lede">
        <h1>Benchmark: frozen suite {data.suite}</h1>
        <p>
          Every problem is generated from a seed and frozen with a SHA-256 hash. Each setup gets the
          same problems, the same rule sentences and the same state descriptions.{" "}
          {priced
            ? "Costs are list prices; the free tiers used here bill nothing."
            : "The model endpoints used here publish no per-token price, so this run reports model calls and tokens instead of dollars."}{" "}
          Intervals are 95% Wilson intervals: with this many tasks, overlapping intervals mean the
          difference is not established.
        </p>
      </div>
      <section className="panel" aria-labelledby="overall-h">
        <header>
          <h2 id="overall-h">All worlds together</h2>
          <span className="hint">{report.records} results</span>
        </header>
        <div className="body">
          <table className="data">
            <thead>
              <tr>
                <th>Setup</th>
                <th className="n">Solved</th>
                <th className="n">95% CI</th>
                <th className="n">Model calls per task</th>
              </tr>
            </thead>
            <tbody>
              {overall(report).map((r) => (
                <tr key={r.setup} className={OURS.has(r.setup) ? "ours" : ""}>
                  <td>{r.label}</td>
                  <td className="n">
                    {r.solved}/{r.n} ({pct(r.solved / r.n)})
                  </td>
                  <td className="n">
                    {pct(r.low)}–{pct(r.high)}
                  </td>
                  <td className="n">{r.calls.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {report.domains.map((domain) => {
        const totals = report.totals.filter((t) => t.domain === domain);
        const sentence = resultSentence(totals);
        return (
          <section className="panel" key={domain}>
            <header>
              <h2>{domain}</h2>
              <span className="hint">
                {totals.reduce((a, t) => a + t.n, 0)} results in {totals.length} setups
              </span>
            </header>
            <div className="body stack-3">
              {sentence ? <p className="result-line">{sentence}</p> : null}
              <SolveRateChart report={report} domain={domain} hidden={hidden} />
              <table className="data">
                <thead>
                  <tr>
                    <th>Setup</th>
                    <th className="n">Solved</th>
                    <th className="n">95% CI</th>
                    {priced ? <th className="n">$/problem</th> : null}
                    {priced ? <th className="n">$/solve</th> : null}
                    <th className="n">Calls</th>
                    <th className="n">Out tokens</th>
                    <th className="n">Plan (ref)</th>
                    <th>Chart</th>
                  </tr>
                </thead>
                <tbody>
                  {totals.map((c) => (
                    <tr
                      key={c.setup}
                      className={OURS.has(c.setup) ? "ours" : ""}
                      data-click
                      onClick={() => navigate(`watch?run=${run}&setup=${c.setup}`)}
                    >
                      <td>{c.label}</td>
                      <td className="n">
                        {c.solved}/{c.n} ({pct(c.rate)})
                      </td>
                      <td className="n">
                        {pct(c.ciLow)}–{pct(c.ciHigh)}
                      </td>
                      {priced ? <td className="n">{usd(c.meanCost)}</td> : null}
                      {priced ? <td className="n">{usd(c.costPerSolve)}</td> : null}
                      <td className="n">{c.meanCalls.toFixed(1)}</td>
                      <td className="n">{Math.round(c.meanOutputTokens)}</td>
                      <td className="n">
                        {c.solved
                          ? `${c.meanPlan.toFixed(1)}${c.meanReference !== null ? ` (${c.meanReference.toFixed(1)})` : ""}`
                          : "–"}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Show ${c.label} in the chart`}
                          checked={!hidden.has(c.setup)}
                          onChange={(e) => {
                            const next = new Set(hidden);
                            if (e.target.checked) next.delete(c.setup);
                            else next.add(c.setup);
                            setHidden(next);
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="note">
                Plan (ref): mean plan length of solved problems, and the reference solver's mean
                length in brackets. Select a row to watch its runs.
              </p>
            </div>
          </section>
        );
      })}
    </div>
  );
}
