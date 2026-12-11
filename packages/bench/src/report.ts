/**
 * Reports: solve rates with 95% Wilson intervals (small samples need them),
 * cost per problem and per solved problem at list prices, and SVG charts
 * that render on GitHub without any JavaScript.
 */
import type { RunRecord } from "./runner.ts";

export interface Cell {
  setup: string;
  label: string;
  domain: string;
  level: number | "all";
  n: number;
  solved: number;
  rate: number;
  ciLow: number;
  ciHigh: number;
  /** Mean dollars per problem (list price). */
  meanCost: number;
  /** Total dollars / problems solved (Infinity when none solved). */
  costPerSolve: number;
  meanInputTokens: number;
  meanOutputTokens: number;
  meanCalls: number;
  meanPlan: number;
  meanReference: number | null;
  meanForks: number | null;
  meanWallMs: number;
  skillSolves: number;
}

export interface Report {
  run: string;
  generatedAt: string;
  records: number;
  setups: Array<{ id: string; label: string }>;
  domains: string[];
  cells: Cell[];
  totals: Cell[];
}

/** Wilson score interval for a binomial proportion. */
export function wilson(successes: number, n: number, z = 1.96): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 1 };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function cell(
  records: RunRecord[],
  setup: string,
  label: string,
  domain: string,
  level: number | "all",
): Cell {
  const n = records.length;
  const solved = records.filter((r) => r.solved).length;
  const ci = wilson(solved, n);
  const totalCost = records.reduce((a, r) => a + r.usage.costUsd, 0);
  const refs = records
    .map((r) => r.referenceLength)
    .filter((x): x is number => typeof x === "number");
  const forks = records
    .map((r) => r.stats?.forks)
    .filter((x): x is number => typeof x === "number");
  return {
    setup,
    label,
    domain,
    level,
    n,
    solved,
    rate: n ? solved / n : 0,
    ciLow: ci.low,
    ciHigh: ci.high,
    meanCost: n ? totalCost / n : 0,
    costPerSolve: solved ? totalCost / solved : Number.POSITIVE_INFINITY,
    meanInputTokens: mean(records.map((r) => r.usage.inputTokens)),
    meanOutputTokens: mean(records.map((r) => r.usage.outputTokens)),
    meanCalls: mean(records.map((r) => r.usage.calls)),
    meanPlan: mean(records.filter((r) => r.solved).map((r) => r.planLength)),
    meanReference: refs.length ? mean(refs) : null,
    meanForks: forks.length ? mean(forks) : null,
    meanWallMs: mean(records.map((r) => r.wallMs)),
    skillSolves: records.filter((r) => r.source === "skill").length,
  };
}

export function buildReport(
  run: string,
  records: RunRecord[],
  setupOrder?: string[],
  now = new Date(),
): Report {
  const order = setupOrder ?? [...new Set(records.map((r) => r.setup))];
  const labels = new Map(records.map((r) => [r.setup, r.setupLabel]));
  const setups = order
    .filter((id) => labels.has(id))
    .map((id) => ({ id, label: labels.get(id) as string }));
  const domains = [...new Set(records.map((r) => r.domain))].sort();
  const cells: Cell[] = [];
  const totals: Cell[] = [];
  for (const s of setups) {
    for (const domain of domains) {
      const rows = records.filter((r) => r.setup === s.id && r.domain === domain);
      if (rows.length === 0) continue;
      for (const level of [...new Set(rows.map((r) => r.level))].sort((a, b) => a - b)) {
        cells.push(
          cell(
            rows.filter((r) => r.level === level),
            s.id,
            s.label,
            domain,
            level,
          ),
        );
      }
      totals.push(cell(rows, s.id, s.label, domain, "all"));
    }
  }
  return {
    run,
    generatedAt: now.toISOString(),
    records: records.filter((r) => setups.some((x) => x.id === r.setup)).length,
    setups,
    domains,
    cells,
    totals,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number) =>
  Number.isFinite(x) ? (x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`) : "n/a";

export function reportMarkdown(report: Report): string {
  const lines: string[] = [];
  lines.push(`# Benchmark run \`${report.run}\``, "");
  lines.push(
    `${report.records} results. Generated ${report.generatedAt}. Costs are Groq list prices; on the free tier the bill is $0.`,
    "",
  );
  lines.push(
    "Solve rates come with 95% Wilson intervals. With small samples, overlapping intervals mean the difference is not established.",
    "",
  );
  for (const domain of report.domains) {
    lines.push(`## ${domain}`, "");
    lines.push(
      "| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |",
    );
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const c of report.totals.filter((t) => t.domain === domain)) {
      const plan = c.solved
        ? `${c.meanPlan.toFixed(1)}${c.meanReference !== null ? ` (${c.meanReference.toFixed(1)})` : ""}`
        : "n/a";
      lines.push(
        `| ${c.label} | ${c.solved}/${c.n} (${pct(c.rate)}) | ${pct(c.ciLow)}–${pct(c.ciHigh)} | ${usd(c.meanCost)} | ${usd(c.costPerSolve)} | ${c.meanCalls.toFixed(1)} | ${Math.round(c.meanOutputTokens)} | ${plan} |`,
      );
    }
    lines.push("", "By level:", "");
    const levels = [
      ...new Set(report.cells.filter((c) => c.domain === domain).map((c) => c.level)),
    ];
    lines.push(`| Setup | ${levels.map((l) => `L${l}`).join(" | ")} |`);
    lines.push(`|---|${levels.map(() => "---").join("|")}|`);
    for (const s of report.setups) {
      const row = levels.map((l) => {
        const c = report.cells.find(
          (x) => x.domain === domain && x.setup === s.id && x.level === l,
        );
        return c ? `${c.solved}/${c.n}` : "–";
      });
      if (row.some((r) => r !== "–")) lines.push(`| ${s.label} | ${row.join(" | ")} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

// ---------- SVG charts ----------

const PALETTE: Record<string, { stroke: string; dash?: string }> = {
  "small-search": { stroke: "#0b6e4f" },
  "small-search-skills": { stroke: "#2a9d8f", dash: "2 3" },
  "small-rank": { stroke: "#3d8b5f", dash: "6 3" },
  "big-solo": { stroke: "#a63d40" },
  "big-retry": { stroke: "#c97b28" },
  "small-solo": { stroke: "#6b7280" },
  "big-search": { stroke: "#7c5c3b", dash: "6 3" },
  "random-legal": { stroke: "#9aa5b1", dash: "3 3" },
  heuristic: { stroke: "#b8c0c8", dash: "1 3" },
};

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Solve rate by level, one line per setup, with 95% interval whiskers. */
export function solveRateSvg(report: Report, domain: string, title?: string): string {
  const cells = report.cells.filter((c) => c.domain === domain);
  const levels = [...new Set(cells.map((c) => c.level as number))].sort((a, b) => a - b);
  const W = 720;
  const H = 360;
  const m = { l: 56, r: 220, t: 44, b: 48 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const x = (i: number) => m.l + (levels.length <= 1 ? iw / 2 : (i * iw) / (levels.length - 1));
  const y = (v: number) => m.t + ih - v * ih;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="IBM Plex Sans, Helvetica, Arial, sans-serif">`,
  );
  parts.push(`<rect width="${W}" height="${H}" fill="#fbfaf7"/>`);
  parts.push(
    `<text x="${m.l}" y="24" font-size="15" font-weight="600" fill="#1d1b16">${esc(title ?? `${domain}: solve rate by difficulty`)}</text>`,
  );
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    parts.push(
      `<line x1="${m.l}" x2="${m.l + iw}" y1="${y(v)}" y2="${y(v)}" stroke="#e4e1d8" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${m.l - 8}" y="${y(v) + 4}" font-size="11" text-anchor="end" fill="#6b6658">${Math.round(v * 100)}%</text>`,
    );
  }
  levels.forEach((l, i) => {
    parts.push(
      `<text x="${x(i)}" y="${H - m.b + 20}" font-size="11" text-anchor="middle" fill="#6b6658">L${l}</text>`,
    );
  });
  let legendY = m.t + 4;
  for (const s of report.setups) {
    const series = levels.map((l) => cells.find((c) => c.setup === s.id && c.level === l));
    if (series.every((c) => !c)) continue;
    const style = PALETTE[s.id] ?? { stroke: "#444" };
    const pts = series.map((c, i) => (c ? `${x(i)},${y(c.rate)}` : null)).filter(Boolean);
    parts.push(
      `<polyline fill="none" stroke="${style.stroke}" stroke-width="2.25" ${style.dash ? `stroke-dasharray="${style.dash}"` : ""} points="${pts.join(" ")}"/>`,
    );
    series.forEach((c, i) => {
      if (!c) return;
      parts.push(
        `<line x1="${x(i)}" x2="${x(i)}" y1="${y(c.ciLow)}" y2="${y(c.ciHigh)}" stroke="${style.stroke}" stroke-opacity="0.35" stroke-width="5" stroke-linecap="round"/>`,
      );
      parts.push(
        `<circle cx="${x(i)}" cy="${y(c.rate)}" r="3.5" fill="${style.stroke}"><title>${esc(`${s.label} L${c.level}: ${c.solved}/${c.n}`)}</title></circle>`,
      );
    });
    parts.push(
      `<line x1="${W - m.r + 16}" x2="${W - m.r + 40}" y1="${legendY}" y2="${legendY}" stroke="${style.stroke}" stroke-width="2.25" ${style.dash ? `stroke-dasharray="${style.dash}"` : ""}/>`,
    );
    parts.push(
      `<text x="${W - m.r + 46}" y="${legendY + 4}" font-size="11" fill="#1d1b16">${esc(s.label)}</text>`,
    );
    legendY += 20;
  }
  parts.push(
    `<text x="${m.l}" y="${H - 10}" font-size="10" fill="#8a8472">Bars: 95% Wilson interval. n per point shown on hover.</text>`,
  );
  parts.push("</svg>");
  return parts.join("\n");
}

/** Cost per solved problem (log-free bar chart, list prices). */
export function costSvg(report: Report, domain: string): string {
  const totals = report.totals.filter((t) => t.domain === domain && t.meanCalls > 0);
  const W = 720;
  const rowH = 30;
  const m = { l: 300, r: 90, t: 44, b: 24 };
  const H = m.t + m.b + rowH * Math.max(1, totals.length);
  const finite = totals.map((t) => t.costPerSolve).filter(Number.isFinite);
  const max = Math.max(...finite, 1e-6);
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="IBM Plex Sans, Helvetica, Arial, sans-serif">`,
  );
  parts.push(`<rect width="${W}" height="${H}" fill="#fbfaf7"/>`);
  parts.push(
    `<text x="16" y="24" font-size="15" font-weight="600" fill="#1d1b16">${esc(`${domain}: dollars per solved problem (list price)`)}</text>`,
  );
  totals.forEach((t, i) => {
    const yy = m.t + i * rowH;
    const style = PALETTE[t.setup] ?? { stroke: "#444" };
    parts.push(
      `<text x="${m.l - 10}" y="${yy + 18}" font-size="12" text-anchor="end" fill="#1d1b16">${esc(t.label)}</text>`,
    );
    if (Number.isFinite(t.costPerSolve)) {
      const w = ((W - m.l - m.r) * t.costPerSolve) / max;
      parts.push(
        `<rect x="${m.l}" y="${yy + 6}" width="${Math.max(2, w)}" height="16" fill="${style.stroke}"/>`,
      );
      parts.push(
        `<text x="${m.l + Math.max(2, w) + 6}" y="${yy + 18}" font-size="11" fill="#1d1b16">${usd(t.costPerSolve)}</text>`,
      );
    } else {
      parts.push(`<text x="${m.l}" y="${yy + 18}" font-size="11" fill="#8a8472">no solves</text>`);
    }
  });
  parts.push("</svg>");
  return parts.join("\n");
}
