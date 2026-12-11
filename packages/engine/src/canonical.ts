/**
 * Rename-invariant world keys (canonical graph labeling).
 *
 * Two worlds that differ only by names (block "A" called "X", and so on) get
 * the same lifted key. That lets the skill graph reuse a solution on renamed
 * copies of a problem. The algorithm is the classic individualization-
 * refinement scheme used by graph canonizers such as nauty, kept small:
 *
 *  1. Color every node by its labels and non-name properties.
 *  2. Refine: recolor each node by its color plus the colors of its typed
 *     neighbors, until the partition stops splitting.
 *  3. If some nodes still share a color, try each of them as "first", refine
 *     again, and keep the lexicographically smallest resulting graph string.
 *
 * The search over ties is capped. When the cap is hit, names break the
 * remaining ties and the form is marked `approximate`; such keys may miss a
 * renamed match, but never produce a wrong one: every reuse is replayed and
 * re-checked by the rules before it counts.
 */
import { sha256Hex, stableStringify } from "./hash.ts";
import type { ActionCall, ActionSpec, PropValue, WorldSnapshot } from "./types.ts";

export interface CanonicalForm {
  /** Rename-invariant key of the world. */
  key: string;
  /** `order[i]` is the node key at canonical position `i`. */
  order: string[];
  /** Node key to canonical position. */
  position: Map<string, number>;
  /** True when tie-breaking ran out of budget and fell back to names. */
  approximate: boolean;
}

function withoutNames(
  props: Record<string, PropValue>,
  ignore: ReadonlySet<string>,
): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const [k, v] of Object.entries(props)) if (!ignore.has(k)) out[k] = v;
  return out;
}

function rank(signatures: string[]): number[] {
  const unique = [...new Set(signatures)].sort();
  const id = new Map(unique.map((s, i) => [s, i]));
  return signatures.map((s) => id.get(s) as number);
}

export function canonicalize(
  world: WorldSnapshot,
  identityProps: readonly string[] = [],
  maxLeaves = 256,
): CanonicalForm {
  const ignore = new Set(["key", ...identityProps]);
  const n = world.nodes.length;
  const indexOf = new Map(world.nodes.map((node, i) => [node.key, i]));
  const base = world.nodes.map(
    (node) =>
      `${[...node.labels].sort().join(":")}|${stableStringify(withoutNames(node.props, ignore))}`,
  );
  const outgoing: Array<Array<[string, number]>> = world.nodes.map(() => []);
  const incoming: Array<Array<[string, number]>> = world.nodes.map(() => []);
  const relSigs: Array<[number, string, number]> = [];
  for (const rel of world.rels) {
    const from = indexOf.get(rel.from);
    const to = indexOf.get(rel.to);
    if (from === undefined || to === undefined) continue;
    const sig = `${rel.type}|${stableStringify(withoutNames(rel.props, ignore))}`;
    outgoing[from]?.push([sig, to]);
    incoming[to]?.push([sig, from]);
    relSigs.push([from, sig, to]);
  }

  const refine = (start: number[]): number[] => {
    let colors = start;
    let count = new Set(colors).size;
    for (;;) {
      const current = colors;
      const sigs = current.map((c, i) => {
        const out = (outgoing[i] ?? [])
          .map(([s, j]) => `${s}>${current[j]}`)
          .sort()
          .join(",");
        const inc = (incoming[i] ?? [])
          .map(([s, j]) => `${s}<${current[j]}`)
          .sort()
          .join(",");
        return `${String(c).padStart(5, "0")}#${out}#${inc}`;
      });
      const next = rank(sigs);
      const nextCount = new Set(next).size;
      if (nextCount === count) return next;
      colors = next;
      count = nextCount;
    }
  };

  const individualize = (colors: number[], v: number): number[] =>
    rank(colors.map((c, i) => `${String(c).padStart(5, "0")}.${i === v ? 0 : 1}`));

  const leafString = (colors: number[]): string => {
    const nodes = new Array<string>(n);
    colors.forEach((c, i) => {
      nodes[c] = base[i] ?? "";
    });
    const rels = relSigs.map(([f, s, t]) => `${colors[f]}>${s}>${colors[t]}`).sort();
    return `${nodes.join(";")}\n${rels.join(";")}`;
  };

  const firstTiedCell = (colors: number[]): number[] | null => {
    const members = new Map<number, number[]>();
    colors.forEach((c, i) => {
      const list = members.get(c);
      if (list) list.push(i);
      else members.set(c, [i]);
    });
    let best: number | null = null;
    for (const [color, list] of members) {
      if (list.length > 1 && (best === null || color < best)) best = color;
    }
    return best === null ? null : (members.get(best) ?? null);
  };

  let best: { text: string; colors: number[] } | null = null;
  let leaves = 0;
  let approximate = false;

  const explore = (colors: number[]): void => {
    if (leaves >= maxLeaves) {
      approximate = true;
      return;
    }
    const refined = refine(colors);
    const cell = firstTiedCell(refined);
    if (cell === null) {
      leaves++;
      const text = leafString(refined);
      if (best === null || text < best.text) best = { text, colors: refined };
      return;
    }
    for (const v of cell) {
      explore(individualize(refined, v));
      if (leaves >= maxLeaves) {
        approximate = true;
        return;
      }
    }
  };

  if (n === 0) {
    return {
      key: sha256Hex("empty").slice(0, 32),
      order: [],
      position: new Map(),
      approximate: false,
    };
  }
  explore(rank(base));

  const winner = best as { text: string; colors: number[] } | null;
  if (winner === null) throw new Error("canonicalize: no leaf reached (this is a bug)");
  const order = new Array<string>(n);
  winner.colors.forEach((c, i) => {
    order[c] = world.nodes[i]?.key ?? "";
  });
  const position = new Map(order.map((key, i) => [key, i]));
  return { key: sha256Hex(winner.text).slice(0, 32), order, position, approximate };
}

/** A call whose node arguments are canonical positions like `"#3"`. */
export type LiftedCall = ActionCall;

/** Replace node-key arguments with canonical positions. */
export function liftCall(call: ActionCall, spec: ActionSpec, form: CanonicalForm): LiftedCall {
  const args: Record<string, string | number> = {};
  for (const param of spec.params) {
    const value = call.args[param.name];
    if (value === undefined) continue;
    if (param.type === "key") {
      const pos = form.position.get(String(value));
      if (pos === undefined) throw new Error(`liftCall: "${String(value)}" is not in the world`);
      args[param.name] = `#${pos}`;
    } else {
      args[param.name] = value;
    }
  }
  return { action: call.action, args };
}

/** Inverse of `liftCall` for the world described by `form`. */
export function lowerCall(
  lifted: LiftedCall,
  spec: ActionSpec,
  form: CanonicalForm,
): ActionCall | null {
  const args: Record<string, string | number> = {};
  for (const param of spec.params) {
    const value = lifted.args[param.name];
    if (value === undefined) return null;
    if (param.type === "key") {
      const m = /^#(\d+)$/.exec(String(value));
      if (!m) return null;
      const key = form.order[Number(m[1])];
      if (key === undefined) return null;
      args[param.name] = key;
    } else {
      args[param.name] = value;
    }
  }
  return { action: lifted.action, args };
}
