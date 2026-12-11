/**
 * Action calls: formatting, tolerant parsing of model output, and shape
 * validation against a domain. Small models write moves in many shapes, so
 * the parser accepts all common ones and reports what it could not read.
 */
import type { ActionCall, ActionSpec, DomainSpec, PruneReason, WorldSnapshot } from "./types.ts";

/** `move(C, table)`: compact, positional, used in prompts, logs and the UI. */
export function formatCall(call: ActionCall, spec?: ActionSpec): string {
  const names = spec ? spec.params.map((p) => p.name) : Object.keys(call.args);
  const values = names.map((name) => String(call.args[name] ?? "?"));
  return `${call.action}(${values.join(", ")})`;
}

/** Stable identity of a call, independent of argument order. */
export function callId(call: ActionCall): string {
  const args = Object.keys(call.args)
    .sort()
    .map((k) => `${k}=${String(call.args[k])}`)
    .join("&");
  return `${call.action}?${args}`;
}

export function sameCall(a: ActionCall, b: ActionCall): boolean {
  return callId(a) === callId(b);
}

/** Remove repeated calls, keeping the first (highest ranked) occurrence. */
export function dedupeCalls(calls: ActionCall[]): ActionCall[] {
  const seen = new Set<string>();
  const out: ActionCall[] = [];
  for (const call of calls) {
    const id = callId(call);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(call);
  }
  return out;
}

function findAction(domain: DomainSpec, name: string): ActionSpec | undefined {
  const wanted = name
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return domain.actions.find((a) => a.name.toLowerCase() === wanted);
}

function coerce(value: unknown): string | number | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/^["'`]|["'`]$/g, "");
    return trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return String(value);
  return undefined;
}

/** Words models put between arguments in prose moves ("move D to the table"). */
// Single letters are never filler: they are often block or peg names ("A").
const FILLER = new Set([
  "to",
  "onto",
  "on",
  "from",
  "the",
  "into",
  "top",
  "of",
  "with",
  "->",
  "=>",
  "→",
]);

function positional(
  domain: DomainSpec,
  name: string,
  values: unknown[],
  dropFiller = false,
): ActionCall | string {
  const spec = findAction(domain, name);
  if (!spec) return `unknown action "${name}"`;
  const cleaned = dropFiller
    ? values.filter(
        (v) => !(typeof v === "string" && FILLER.has(v.toLowerCase().replace(/[.,;:]$/, ""))),
      )
    : values;
  const args: Record<string, string | number> = {};
  spec.params.forEach((param, i) => {
    const raw = cleaned[i];
    const v = coerce(typeof raw === "string" ? raw.replace(/[.,;:]$/, "") : raw);
    if (v !== undefined) args[param.name] = v;
  });
  return { action: spec.name, args };
}

/**
 * Parse one item of model output into a call. Accepted shapes:
 *  - `{ "action": "move", "args": { "block": "C", "to": "table" } }`
 *  - `{ "action": "move", "block": "C", "to": "table" }`
 *  - `["move", "C", "table"]`
 *  - `"move(C, table)"`, `"move C table"`, `"move block=C to=table"`
 * Returns an error string when the item cannot be read.
 */
export function parseCall(domain: DomainSpec, item: unknown): ActionCall | string {
  if (Array.isArray(item)) {
    if (item.length === 0 || typeof item[0] !== "string") return "empty or unnamed array move";
    return positional(domain, item[0], item.slice(1));
  }
  if (typeof item === "string") {
    const text = item.trim();
    const fn = /^([A-Za-z_][\w-]*)\s*\((.*)\)\s*$/s.exec(text);
    if (fn) {
      const name = fn[1] ?? "";
      const inner = (fn[2] ?? "").trim();
      if (inner.includes("=") || inner.includes(":")) {
        return named(domain, name, inner.split(","));
      }
      const parts = inner.length === 0 ? [] : inner.split(",").map((s) => s.trim());
      return positional(domain, name, parts);
    }
    const words = text
      .replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "")
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) return "empty move";
    const [name, ...rest] = words;
    if (rest.some((w) => w.includes("="))) return named(domain, name ?? "", rest);
    return positional(domain, (name ?? "").replace(/[:,]$/, ""), rest, true);
  }
  if (item !== null && typeof item === "object") {
    const obj = item as Record<string, unknown>;
    const name = obj["action"] ?? obj["name"] ?? obj["op"] ?? obj["tool"];
    if (typeof name !== "string") return "move object without an action name";
    const spec = findAction(domain, name);
    if (!spec) return `unknown action "${name}"`;
    const source =
      obj["args"] !== null && typeof obj["args"] === "object" && !Array.isArray(obj["args"])
        ? (obj["args"] as Record<string, unknown>)
        : obj["arguments"] !== null && typeof obj["arguments"] === "object"
          ? (obj["arguments"] as Record<string, unknown>)
          : obj;
    if (Array.isArray(obj["args"])) return positional(domain, spec.name, obj["args"] as unknown[]);
    const args: Record<string, string | number> = {};
    for (const param of spec.params) {
      const v = coerce(source[param.name]);
      if (v !== undefined) args[param.name] = v;
    }
    return { action: spec.name, args };
  }
  return `unreadable move ${JSON.stringify(item)}`;
}

function named(domain: DomainSpec, name: string, pairs: string[]): ActionCall | string {
  const spec = findAction(domain, name);
  if (!spec) return `unknown action "${name}"`;
  const args: Record<string, string | number> = {};
  for (const pair of pairs) {
    const m = /^\s*([\w-]+)\s*[=:]\s*(.+?)\s*$/.exec(pair);
    if (!m) continue;
    const key = m[1] ?? "";
    const value = coerce(m[2]);
    if (spec.params.some((p) => p.name === key) && value !== undefined) args[key] = value;
  }
  return { action: spec.name, args };
}

/**
 * Check that a call names a real action with well-typed arguments that refer
 * to existing nodes. This needs no database: it reads the snapshot directly.
 */
export function checkCallShape(
  domain: DomainSpec,
  call: ActionCall,
  world: WorldSnapshot,
): PruneReason | null {
  const spec = domain.actions.find((a) => a.name === call.action);
  if (!spec) {
    return {
      kind: "unknown-action",
      detail: `"${call.action}" is not an action here. Actions: ${domain.actions.map((a) => a.name).join(", ")}.`,
    };
  }
  for (const param of spec.params) {
    const value = call.args[param.name];
    if (value === undefined || value === "") {
      return { kind: "bad-args", detail: `${spec.name} needs "${param.name}" (${param.doc}).` };
    }
    if (param.type === "int") {
      const n = typeof value === "number" ? value : Number(value);
      if (!Number.isInteger(n)) {
        return {
          kind: "bad-args",
          detail: `"${param.name}" must be a whole number, got "${value}".`,
        };
      }
      call.args[param.name] = n;
    }
    if (param.type === "key") {
      const key = String(value);
      const node =
        world.nodes.find((n) => n.key === key) ??
        world.nodes.find((n) => n.key.toLowerCase() === key.toLowerCase());
      if (!node) return { kind: "bad-args", detail: `There is no "${key}" in this world.` };
      if (node.key !== key) call.args[param.name] = node.key;
      if (param.label && !node.labels.includes(param.label)) {
        return {
          kind: "bad-args",
          detail: `"${node.key}" is a ${node.labels.join("/")}, but ${param.name} must be a ${param.label}.`,
        };
      }
    }
  }
  const extra = Object.keys(call.args).filter((k) => !spec.params.some((p) => p.name === k));
  for (const k of extra) delete call.args[k];
  return null;
}

/** Human sentence for a rejection, used in model feedback and the UI. */
export function describeReason(reason: PruneReason): string {
  switch (reason.kind) {
    case "precondition":
    case "invariant":
    case "policy":
      return `${reason.text}${reason.violations.length ? ` (${reason.violations.slice(0, 2).join("; ")})` : ""}`;
    default:
      return reason.detail;
  }
}
