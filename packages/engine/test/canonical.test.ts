import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  canonicalize,
  liftCall,
  lowerCall,
  type ActionSpec,
  type WorldSnapshot,
} from "../src/index.ts";

function renamed(world: WorldSnapshot, map: (k: string) => string): WorldSnapshot {
  return {
    nodes: world.nodes.map((n) => ({
      ...n,
      key: map(n.key),
      props: { ...n.props, name: map(n.key) },
    })),
    rels: world.rels.map((r) => ({ ...r, from: map(r.from), to: map(r.to) })),
  };
}

/** Random small labeled multigraph generator for property tests. */
const worldArb = fc
  .record({
    n: fc.integer({ min: 1, max: 9 }),
    edges: fc.array(fc.tuple(fc.nat(8), fc.nat(8), fc.constantFrom("ON", "GOAL_ON", "DOOR")), {
      maxLength: 14,
    }),
    labels: fc.array(fc.constantFrom("Block", "Room"), { minLength: 9, maxLength: 9 }),
    weights: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 9, maxLength: 9 }),
  })
  .map(({ n, edges, labels, weights }): WorldSnapshot => {
    const keys = Array.from({ length: n }, (_, i) => `n${i}`);
    return {
      nodes: keys.map((key, i) => ({
        key,
        labels: [labels[i] ?? "Block"],
        props: { name: key, w: weights[i] ?? 0 },
      })),
      rels: edges
        .filter(([a, b]) => a < n && b < n)
        .map(([a, b, type]) => ({ type, from: `n${a}`, to: `n${b}`, props: {} })),
    };
  });

describe("canonicalize (rename-invariant keys)", () => {
  it("gives renamed copies of a world the same key", () => {
    fc.assert(
      fc.property(worldArb, fc.integer({ min: 1, max: 1_000_000 }), (world, salt) => {
        const perm = [...world.nodes.map((n) => n.key)].sort(() => 0).reverse();
        const mapping = new Map(
          world.nodes.map((n, i) => [n.key, `x${(salt + i * 7919) % 1_000_003}_${perm[i]}`]),
        );
        const a = canonicalize(world, ["name"]);
        const b = canonicalize(
          renamed(world, (k) => mapping.get(k) ?? k),
          ["name"],
        );
        if (!a.approximate && !b.approximate) expect(b.key).toBe(a.key);
      }),
      { numRuns: 150 },
    );
  });

  it("distinguishes worlds with different structure", () => {
    const base: WorldSnapshot = {
      nodes: [
        { key: "a", labels: ["Block"], props: {} },
        { key: "b", labels: ["Block"], props: {} },
        { key: "t", labels: ["Table"], props: {} },
      ],
      rels: [
        { type: "ON", from: "a", to: "t", props: {} },
        { type: "ON", from: "b", to: "a", props: {} },
      ],
    };
    const flat: WorldSnapshot = {
      ...base,
      rels: [base.rels[0]!, { type: "ON", from: "b", to: "t", props: {} }],
    };
    expect(canonicalize(base).key).not.toBe(canonicalize(flat).key);
  });

  it("does not ignore non-name properties", () => {
    const w = (size: number): WorldSnapshot => ({
      nodes: [{ key: "d", labels: ["Disk"], props: { size } }],
      rels: [],
    });
    expect(canonicalize(w(1)).key).not.toBe(canonicalize(w(2)).key);
  });

  it("lifts and lowers calls through canonical positions", () => {
    const spec: ActionSpec = {
      name: "move",
      summary: "",
      params: [
        { name: "block", type: "key", doc: "" },
        { name: "to", type: "key", doc: "" },
      ],
      pre: [],
      effect: [],
    };
    const world: WorldSnapshot = {
      nodes: [
        { key: "A", labels: ["Block"], props: { name: "A" } },
        { key: "B", labels: ["Block"], props: { name: "B" } },
        { key: "table", labels: ["Table"], props: { name: "table" } },
      ],
      rels: [
        { type: "ON", from: "A", to: "table", props: {} },
        { type: "ON", from: "B", to: "A", props: {} },
      ],
    };
    const copy = renamed(world, (k) => (k === "A" ? "X" : k === "B" ? "Y" : k));
    const formA = canonicalize(world, ["name"]);
    const formB = canonicalize(copy, ["name"]);
    expect(formA.key).toBe(formB.key);
    const lifted = liftCall({ action: "move", args: { block: "B", to: "table" } }, spec, formA);
    expect(lowerCall(lifted, spec, formB)).toEqual({
      action: "move",
      args: { block: "Y", to: "table" },
    });
  });

  it("handles symmetric worlds within the tie-breaking budget", () => {
    const n = 7;
    const world: WorldSnapshot = {
      nodes: [
        { key: "t", labels: ["Table"], props: {} },
        ...Array.from({ length: n }, (_, i) => ({
          key: `b${i}`,
          labels: ["Block"],
          props: { name: `b${i}` },
        })),
      ],
      rels: Array.from({ length: n }, (_, i) => ({
        type: "ON",
        from: `b${i}`,
        to: "t",
        props: {},
      })),
    };
    const form = canonicalize(world, ["name"], 64);
    // 7 interchangeable blocks: refinement plus a bounded search still yields one key
    const other = canonicalize(
      renamed(world, (k) => (k === "t" ? k : `z${k}`)),
      ["name"],
      64,
    );
    expect(form.key).toBe(other.key);
  });
});
