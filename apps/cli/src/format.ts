/** Small terminal formatting helpers (no colors when output is not a TTY). */
import pc from "picocolors";

export const color = {
  ok: (s: string) => pc.green(s),
  bad: (s: string) => pc.red(s),
  dim: (s: string) => pc.dim(s),
  bold: (s: string) => pc.bold(s),
  warn: (s: string) => pc.yellow(s),
};

export function usd(x: number): string {
  if (!Number.isFinite(x)) return "n/a";
  return x < 0.01 ? `$${x.toFixed(5)}` : `$${x.toFixed(4)}`;
}

export function ms(x: number): string {
  return x >= 10_000 ? `${(x / 1000).toFixed(1)}s` : `${Math.round(x)}ms`;
}

/** Mask a secret for display: first 4 and last 4 characters only. */
export function mask(secret: string | undefined): string {
  if (!secret) return "(not set)";
  if (secret.length <= 10) return "****";
  return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}

export function table(rows: string[][]): string {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length))) ?? [];
  return rows.map((r) => r.map((c, i) => c.padEnd(widths[i] ?? 0)).join("  ")).join("\n");
}
