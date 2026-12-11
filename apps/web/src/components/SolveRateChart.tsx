/**
 * Solve rate by level, one line per setup. Only the headline pair (the model
 * with Relate, and the same model alone) carries 95% interval bars; drawing
 * them for every series turns the chart into rain.
 */
import type { Report } from "../data/api.ts";

const STYLE: Record<string, { stroke: string; dash?: string }> = {
  "slm-frontier": { stroke: "var(--kept)" },
  "slm-frontier-skills": { stroke: "var(--memory)", dash: "2 3" },
  "moe-frontier": { stroke: "#3d8b5f", dash: "6 3" },
  "slm-solo": { stroke: "var(--pruned)" },
  "slm-solo-fast": { stroke: "#d77a73", dash: "4 2" },
  "moe-solo": { stroke: "#9a6b4b", dash: "4 2" },
  "ctrl-heuristic": { stroke: "var(--ink-2)", dash: "1 3" },
  "ctrl-goal": { stroke: "var(--ink-3)", dash: "5 3" },
  "ctrl-random": { stroke: "var(--ink-3)", dash: "3 3" },
  "small-search": { stroke: "var(--kept)" },
  "small-search-skills": { stroke: "var(--memory)", dash: "2 3" },
  "small-rank": { stroke: "var(--kept)", dash: "6 3" },
  "mid-search": { stroke: "#3d8b5f", dash: "4 2" },
  "big-solo": { stroke: "var(--pruned)" },
  "big-solo-default": { stroke: "#d77a73", dash: "4 2" },
  "big-retry": { stroke: "#c97b28" },
  "small-solo": { stroke: "var(--ink-2)" },
  "mid-solo": { stroke: "#9a6b4b", dash: "4 2" },
  "big-search": { stroke: "var(--model)", dash: "6 3" },
  "random-legal": { stroke: "var(--ink-3)", dash: "3 3" },
  heuristic: { stroke: "var(--ink-2)", dash: "1 3" },
};

/** The series that carry interval bars and a heavier line. */
const HEADLINE = new Set(["slm-frontier", "slm-solo", "small-search", "big-solo"]);

export function SolveRateChart({
  report,
  domain,
  hidden,
}: {
  report: Report;
  domain: string;
  hidden?: Set<string>;
}) {
  const cells = report.cells.filter((c) => c.domain === domain && typeof c.level === "number");
  const levels = [...new Set(cells.map((c) => c.level as number))].sort((a, b) => a - b);
  const W = 760;
  const H = 260;
  const m = { l: 52, r: 20, t: 14, b: 30 };
  const pad = 22;
  const iw = W - m.l - m.r - 2 * pad;
  const ih = H - m.t - m.b;
  const x = (i: number) =>
    m.l + pad + (levels.length <= 1 ? iw / 2 : (i * iw) / (levels.length - 1));
  const y = (v: number) => m.t + ih - v * ih;
  const setups = report.setups.filter(
    (s) => !hidden?.has(s.id) && cells.some((c) => c.setup === s.id),
  );
  // Offset each series a little so equal points do not hide each other.
  const offset = (k: number) => (setups.length <= 1 ? 0 : (k - (setups.length - 1) / 2) * 4);
  return (
    <figure className="chart" style={{ margin: 0 }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={`Solve rate by level for ${domain}`}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <g key={v}>
            <line x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} stroke="var(--rule-2)" />
            <text
              x={m.l - 8}
              y={y(v) + 4}
              fontSize="11"
              textAnchor="end"
              fill="var(--ink-2)"
              className="num"
            >
              {Math.round(v * 100)}%
            </text>
          </g>
        ))}
        {levels.map((l, i) => (
          <text key={l} x={x(i)} y={H - 10} fontSize="11" textAnchor="middle" fill="var(--ink-2)">
            level {l}
          </text>
        ))}
        {setups.map((s, k) => {
          const style = STYLE[s.id] ?? { stroke: "var(--ink)" };
          const strong = HEADLINE.has(s.id);
          const dx = offset(k);
          const series = levels.map((l) => cells.find((c) => c.setup === s.id && c.level === l));
          const pts = series
            .map((c, i) => (c ? `${x(i) + dx},${y(c.rate)}` : null))
            .filter(Boolean) as string[];
          return (
            <g key={s.id}>
              <polyline
                fill="none"
                stroke={style.stroke}
                strokeWidth={strong ? 2.75 : 1.5}
                strokeDasharray={style.dash}
                points={pts.join(" ")}
              />
              {series.map((c, i) =>
                c ? (
                  <g key={i}>
                    {strong ? (
                      <line
                        x1={x(i) + dx}
                        x2={x(i) + dx}
                        y1={y(c.ciLow)}
                        y2={y(c.ciHigh)}
                        stroke={style.stroke}
                        strokeOpacity={0.3}
                        strokeWidth={2}
                      />
                    ) : null}
                    <circle cx={x(i) + dx} cy={y(c.rate)} r={strong ? 4 : 2.75} fill={style.stroke}>
                      <title>{`${s.label}, level ${String(c.level)}: ${c.solved}/${c.n} solved (95% CI ${Math.round(c.ciLow * 100)}–${Math.round(c.ciHigh * 100)}%)`}</title>
                    </circle>
                  </g>
                ) : null,
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="row" style={{ gap: "var(--s3)", marginTop: 6 }}>
        {setups.map((s) => {
          const style = STYLE[s.id] ?? { stroke: "var(--ink)" };
          return (
            <span key={s.id} className="row note" style={{ gap: 6 }}>
              <svg width="22" height="8" aria-hidden="true">
                <line
                  x1="0"
                  x2="22"
                  y1="4"
                  y2="4"
                  stroke={style.stroke}
                  strokeWidth={HEADLINE.has(s.id) ? 2.75 : 1.5}
                  strokeDasharray={style.dash}
                />
              </svg>
              {s.label}
            </span>
          );
        })}
        <span className="note">Vertical bars: 95% interval for the two solid lines.</span>
      </figcaption>
    </figure>
  );
}
