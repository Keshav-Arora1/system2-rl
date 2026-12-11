/**
 * Tower of Hanoi: move a tower of disks from one peg to another, one disk at
 * a time, never putting a larger disk on a smaller one. The optimal plan has
 * 2^n - 1 moves, so plans get long fast: a classic long-horizon test.
 *
 * Graph:  (:Disk {size})-[:ON]->(:Disk|:Peg)        current support
 *         (:Disk)-[:GOAL_ON]->(:Disk|:Peg)          final tower on the target peg
 */
import type { ActionCall, DomainSpec, Rng, WorldSnapshot } from "@s2rl/engine";

export interface HanoiInstance {
  disks: number;
  pegs: string[];
  from: string;
  to: string;
}

const disk = (size: number) => `d${size}`;

// Top disk of a peg: on the peg's chain, with nothing on it.
const TOP_OF = (param: string) =>
  `MATCH (top:Disk)-[:ON*1..20]->(:Peg {key: $${param}}) WHERE NOT EXISTS { (:Disk)-[:ON]->(top) }`;

export const hanoi: DomainSpec<HanoiInstance> = {
  id: "hanoi",
  title: "Tower of Hanoi",
  summary:
    "Move the whole tower to the target peg. Move one top disk at a time and never put a larger disk on a smaller one.",
  identityProps: ["name"],
  actions: [
    {
      name: "move",
      summary: "Move the top disk of one peg onto another peg.",
      params: [
        { name: "from", type: "key", label: "Peg", doc: "the peg to take the top disk from" },
        { name: "to", type: "key", label: "Peg", doc: "the peg to put it on" },
      ],
      pre: [
        {
          id: "different-pegs",
          kind: "precondition",
          text: "A disk must move to a different peg.",
          cypher: `WITH $from AS f, $to AS t WHERE f = t RETURN 'from and to are both ' + f AS violation`,
        },
        {
          id: "peg-has-a-disk",
          kind: "precondition",
          text: "You can only move from a peg that has a disk on it.",
          cypher: `MATCH (p:Peg {key: $from}) WHERE NOT EXISTS { (:Disk)-[:ON]->(p) } RETURN 'peg ' + p.key + ' is empty' AS violation`,
        },
        {
          id: "smaller-on-larger",
          kind: "precondition",
          text: "A disk can only go on an empty peg or on a larger disk.",
          cypher: `MATCH (top:Disk)-[:ON*1..20]->(:Peg {key: $from}) WHERE NOT EXISTS { (:Disk)-[:ON]->(top) }
MATCH (dest:Disk)-[:ON*1..20]->(:Peg {key: $to}) WHERE NOT EXISTS { (:Disk)-[:ON]->(dest) }
WITH top, dest WHERE dest.size < top.size
RETURN 'disk ' + toString(top.size) + ' cannot go on smaller disk ' + toString(dest.size) AS violation`,
        },
      ],
      effect: [
        `${TOP_OF("from")}
MATCH (top)-[r:ON]->() DELETE r SET top.moving = true`,
        `MATCH (top:Disk {moving: true}), (peg:Peg {key: $to})
OPTIONAL MATCH (dest:Disk)-[:ON*1..20]->(peg) WHERE NOT EXISTS { (:Disk)-[:ON]->(dest) } AND dest <> top
WITH top, coalesce(dest, peg) AS below
CREATE (top)-[:ON]->(below)
REMOVE top.moving`,
      ],
      enumerate: `MATCH (f:Peg), (t:Peg) WHERE f <> t AND EXISTS { (:Disk)-[:ON]->(f) }
RETURN f.key AS from, t.key AS to ORDER BY from, to`,
    },
  ],
  invariants: [
    {
      id: "no-larger-on-smaller",
      kind: "invariant",
      text: "A larger disk never sits on a smaller one.",
      cypher: `MATCH (a:Disk)-[:ON]->(b:Disk) WHERE a.size > b.size RETURN 'disk ' + toString(a.size) + ' is on disk ' + toString(b.size) AS violation`,
    },
    {
      id: "one-support",
      kind: "invariant",
      text: "Every disk rests on exactly one thing.",
      cypher: `MATCH (d:Disk) WITH d, COUNT { (d)-[:ON]->() } AS c WHERE c <> 1 RETURN 'disk ' + toString(d.size) + ' rests on ' + toString(c) + ' things' AS violation`,
    },
  ],
  goal: {
    cypher: `MATCH (d:Disk)-[:GOAL_ON]->(t) RETURN count(*) AS total, sum(CASE WHEN EXISTS { (d)-[:ON]->(t) } THEN 1 ELSE 0 END) AS met`,
  },
  heuristic: {
    // Disks not yet in their final place, counting from the bottom of the target tower.
    cypher: `MATCH (d:Disk)
WITH d, COUNT { MATCH (d)-[:ON*0..20]->(c:Disk)-[:ON]->(s) WHERE NOT EXISTS { (c)-[:GOAL_ON]->(s) } } AS bad
RETURN sum(CASE WHEN bad > 0 THEN 1 ELSE 0 END) AS h`,
    fn: (world) => {
      const on = new Map<string, string>();
      const goalOn = new Map<string, string>();
      const pegs = new Set(world.nodes.filter((n) => n.labels.includes("Peg")).map((n) => n.key));
      for (const r of world.rels) {
        if (r.type === "ON") on.set(r.from, r.to);
        else if (r.type === "GOAL_ON") goalOn.set(r.from, r.to);
      }
      const good = (d: string, depth: number): boolean => {
        const s = on.get(d);
        if (s === undefined || s !== goalOn.get(d)) return false;
        return pegs.has(s) || depth > 32 ? true : good(s, depth + 1);
      };
      return world.nodes.filter((n) => n.labels.includes("Disk") && !good(n.key, 0)).length;
    },
  },
  mutable: { rels: ["ON"], nodeProps: ["moving"] },
  levels: [
    { level: 1, label: "3 disks" },
    { level: 2, label: "4 disks" },
    { level: 3, label: "5 disks" },
    { level: 4, label: "6 disks" },
  ],
  build: (instance) => {
    const nodes: WorldSnapshot["nodes"] = [
      ...instance.pegs.map((p) => ({ key: p, labels: ["Peg"], props: { name: p } })),
      ...Array.from({ length: instance.disks }, (_, i) => ({
        key: disk(i + 1),
        labels: ["Disk"],
        props: { size: i + 1 },
      })),
    ];
    const rels: WorldSnapshot["rels"] = [];
    for (let size = instance.disks; size >= 1; size--) {
      const below = size === instance.disks ? null : disk(size + 1);
      rels.push({ type: "ON", from: disk(size), to: below ?? instance.from, props: {} });
      rels.push({ type: "GOAL_ON", from: disk(size), to: below ?? instance.to, props: {} });
    }
    return { nodes, rels };
  },
  describeGoal: (instance) =>
    `Move all ${instance.disks} disks to peg ${instance.to}, largest at the bottom.`,
  renderState: (world) => {
    const pegs = world.nodes
      .filter((n) => n.labels.includes("Peg"))
      .map((n) => n.key)
      .sort();
    const size = new Map(
      world.nodes
        .filter((n) => n.labels.includes("Disk"))
        .map((n) => [n.key, Number(n.props["size"])]),
    );
    const above = new Map<string, string>();
    for (const r of world.rels) if (r.type === "ON") above.set(r.to, r.from);
    const tower = (peg: string) => {
      const out: number[] = [];
      for (let cur = above.get(peg); cur !== undefined && out.length < 32; cur = above.get(cur))
        out.push(size.get(cur) ?? 0);
      return out;
    };
    return `Pegs (bottom to top, numbers are disk sizes): ${pegs.map((p) => `${p}: [${tower(p).join(" ")}]`).join("  ")}`;
  },
  generate: (rng: Rng, level: number) => {
    const pegs = ["A", "B", "C"];
    const from = rng.pick(pegs);
    const to = rng.pick(pegs.filter((p) => p !== from));
    return { disks: level + 2, pegs, from, to };
  },
  reference: (instance) =>
    solveHanoi(
      instance.disks,
      instance.from,
      instance.to,
      instance.pegs.find((p) => p !== instance.from && p !== instance.to) as string,
    ),
};

export function solveHanoi(n: number, from: string, to: string, via: string): ActionCall[] {
  if (n === 0) return [];
  return [
    ...solveHanoi(n - 1, from, via, to),
    { action: "move", args: { from, to } },
    ...solveHanoi(n - 1, via, to, from),
  ];
}
