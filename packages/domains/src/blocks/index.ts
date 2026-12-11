/**
 * Blocks World: the classic planning benchmark (used by PlanBench and many
 * "can LLMs plan?" papers). Blocks sit in stacks on a table; one move picks
 * up a clear block and puts it on the table or on another clear block.
 *
 * Graph:  (:Block)-[:ON]->(:Block|:Table)       where things are now
 *         (:Block)-[:GOAL_ON]->(:Block|:Table)  where things must end up
 */
import type { ActionCall, DomainSpec, Rng, WorldSnapshot } from "@s2rl/engine";

export interface BlocksInstance {
  blocks: string[];
  /** Stacks bottom to top, e.g. [["A", "B"], ["C"]] means B is on A. */
  start: string[][];
  goal: string[][];
}

const TABLE = "table";

export const blocks: DomainSpec<BlocksInstance> = {
  id: "blocks",
  title: "Blocks World",
  summary:
    "Rearrange stacks of blocks into goal stacks, one block at a time. A block can only move when nothing is on top of it, and only onto the table or another clear block.",
  identityProps: ["name"],
  actions: [
    {
      name: "move",
      summary: "Move a clear block onto the table or onto another clear block.",
      params: [
        { name: "block", type: "key", label: "Block", doc: "the block to move" },
        { name: "to", type: "key", doc: `a block, or "${TABLE}"` },
      ],
      pre: [
        {
          id: "not-onto-itself",
          kind: "precondition",
          text: "A block cannot be moved onto itself.",
          cypher: `WITH $block AS b, $to AS t WHERE b = t RETURN 'cannot put ' + b + ' on itself' AS violation`,
        },
        {
          id: "target-is-block-or-table",
          kind: "precondition",
          text: "Blocks can only be put on the table or on another block.",
          cypher: `MATCH (t {key: $to}) WHERE NOT (t:Block OR t:Table) RETURN t.key + ' is not a block or the table' AS violation`,
        },
        {
          id: "block-must-be-clear",
          kind: "precondition",
          text: "You can only move a block that has nothing on top of it.",
          cypher: `MATCH (x:Block)-[:ON]->(b:Block {key: $block}) RETURN x.key + ' is on top of ' + b.key AS violation`,
        },
        {
          id: "target-must-be-clear",
          kind: "precondition",
          text: "You can only put a block on a block that has nothing on top of it.",
          cypher: `MATCH (x:Block)-[:ON]->(t:Block {key: $to}) RETURN x.key + ' is on top of ' + t.key AS violation`,
        },
        // No "must change something" rule on purpose: a no-op move is harmless in a
        // full plan, so judging plans strictly on it would punish baselines unfairly.
        // Inside search a no-op returns to the same state and is pruned as a cycle.
      ],
      effect: [
        `MATCH (b:Block {key: $block})-[r:ON]->() DELETE r`,
        `MATCH (b:Block {key: $block}), (t {key: $to}) CREATE (b)-[:ON]->(t)`,
      ],
      // Legal moves that change something (no-ops are legal but useless, so they are not listed).
      enumerate: `MATCH (b:Block) WHERE NOT EXISTS { (:Block)-[:ON]->(b) }
MATCH (t) WHERE (t:Table OR (t:Block AND NOT EXISTS { (:Block)-[:ON]->(t) })) AND t <> b AND NOT EXISTS { (b)-[:ON]->(t) }
RETURN b.key AS block, t.key AS to ORDER BY block, to`,
    },
  ],
  invariants: [
    {
      id: "one-support",
      kind: "invariant",
      text: "Every block rests on exactly one thing.",
      cypher: `MATCH (b:Block) WITH b, COUNT { (b)-[:ON]->() } AS c WHERE c <> 1 RETURN b.key + ' rests on ' + toString(c) + ' things' AS violation`,
    },
    {
      id: "one-block-on-top",
      kind: "invariant",
      text: "At most one block sits directly on another block.",
      cypher: `MATCH (x:Block)-[:ON]->(t:Block) WITH t, count(x) AS c WHERE c > 1 RETURN toString(c) + ' blocks are on ' + t.key AS violation`,
    },
    {
      id: "no-cycles",
      kind: "invariant",
      text: "Blocks cannot be stacked in a loop.",
      cypher: `MATCH (b:Block)-[:ON*1..40]->(b) RETURN DISTINCT 'blocks form a loop through ' + b.key AS violation`,
    },
  ],
  goal: {
    cypher: `MATCH (b:Block)-[:GOAL_ON]->(t)
RETURN count(*) AS total, sum(CASE WHEN EXISTS { (b)-[:ON]->(t) } THEN 1 ELSE 0 END) AS met`,
  },
  heuristic: {
    // A block is well placed when it and everything under it already match the goal.
    // Every block that is not well placed must move at least once.
    cypher: `MATCH (b:Block)
WITH b, COUNT { MATCH (b)-[:ON*0..40]->(c:Block)-[:ON]->(s) WHERE NOT EXISTS { (c)-[:GOAL_ON]->(s) } } AS bad
RETURN sum(CASE WHEN bad > 0 THEN 1 ELSE 0 END) AS h`,
    fn: misplacedBlocks,
  },
  // Moves only rewire ON relationships; forks read back and restore just those.
  mutable: { rels: ["ON"] },
  levels: [
    { level: 1, label: "4 blocks" },
    { level: 2, label: "6 blocks" },
    { level: 3, label: "8 blocks" },
    { level: 4, label: "10 blocks" },
    { level: 5, label: "12 blocks" },
    { level: 6, label: "14 blocks" },
  ],
  build: buildBlocks,
  describeGoal: (instance) =>
    `Build these stacks (bottom to top): ${formatStacks(instance.goal)}. Every block is part of the goal.`,
  // The clear-block list is derived from the graph and shown to every setup (models alone too),
  // so no setup gets information another lacks.
  renderState: (world) => {
    const stacks = stacksOf(world, "ON");
    const clear = stacks
      .map((s) => s[s.length - 1])
      .filter(Boolean)
      .sort();
    return `Stacks now (bottom to top): ${formatStacks(stacks)}. Clear blocks (nothing on top): ${clear.join(", ")}.`;
  },
  generate: generateBlocks,
  reference: solveBlocks,
};

export function blockCount(level: number): number {
  return 2 + 2 * level;
}

/** Same number as the heuristic's Cypher query, computed from the snapshot (fast path). */
export function misplacedBlocks(world: WorldSnapshot): number {
  const on = new Map<string, string>();
  const goalOn = new Map<string, string>();
  for (const r of world.rels) {
    if (r.type === "ON") on.set(r.from, r.to);
    else if (r.type === "GOAL_ON") goalOn.set(r.from, r.to);
  }
  const memo = new Map<string, boolean>();
  const good = (b: string, depth: number): boolean => {
    const known = memo.get(b);
    if (known !== undefined) return known;
    const support = on.get(b);
    let ok = support !== undefined && support === goalOn.get(b);
    if (ok && support !== TABLE && depth < 64) ok = good(support as string, depth + 1);
    memo.set(b, ok);
    return ok;
  };
  let bad = 0;
  for (const node of world.nodes) if (node.labels.includes("Block") && !good(node.key, 0)) bad++;
  return bad;
}

export function buildBlocks(instance: BlocksInstance): WorldSnapshot {
  const nodes: WorldSnapshot["nodes"] = [
    { key: TABLE, labels: ["Table"], props: { name: TABLE } },
    ...instance.blocks.map((b) => ({ key: b, labels: ["Block"], props: { name: b } })),
  ];
  const rels: WorldSnapshot["rels"] = [];
  const wire = (stacks: string[][], type: string) => {
    for (const stack of stacks) {
      stack.forEach((block, i) => {
        rels.push({ type, from: block, to: i === 0 ? TABLE : (stack[i - 1] as string), props: {} });
      });
    }
  };
  wire(instance.start, "ON");
  wire(instance.goal, "GOAL_ON");
  return { nodes, rels };
}

/** Read stacks (bottom to top) from a world, following `type` relationships. */
export function stacksOf(world: WorldSnapshot, type: "ON" | "GOAL_ON"): string[][] {
  const below = new Map<string, string>();
  for (const r of world.rels) if (r.type === type) below.set(r.from, r.to);
  const above = new Map<string, string>();
  for (const [b, t] of below) if (t !== TABLE) above.set(t, b);
  const bottoms = [...below.entries()]
    .filter(([, t]) => t === TABLE)
    .map(([b]) => b)
    .sort();
  return bottoms.map((bottom) => {
    const stack = [bottom];
    let top = above.get(bottom);
    while (top !== undefined && stack.length <= below.size) {
      stack.push(top);
      top = above.get(top);
    }
    return stack;
  });
}

export function formatStacks(stacks: string[][]): string {
  return stacks.map((s) => `[${s.join(" ")}]`).join(" ");
}

const NAMES = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

function randomStacks(rng: Rng, blocksIn: string[]): string[][] {
  const order = rng.shuffle([...blocksIn]);
  const stacks: string[][] = [];
  for (const b of order) {
    // Start a new stack with probability ~1/3, otherwise grow a random stack.
    if (stacks.length === 0 || rng.next() < 0.33) stacks.push([b]);
    else rng.pick(stacks).push(b);
  }
  return stacks;
}

function canonicalStacks(stacks: string[][]): string {
  return stacks
    .map((s) => s.join(","))
    .sort()
    .join("|");
}

export function generateBlocks(rng: Rng, level: number): BlocksInstance {
  const n = blockCount(level);
  const names = NAMES.slice(0, n);
  const start = randomStacks(rng, names);
  let goal = randomStacks(rng, names);
  for (let i = 0; i < 20 && canonicalStacks(goal) === canonicalStacks(start); i++)
    goal = randomStacks(rng, names);
  return { blocks: names, start, goal };
}

/**
 * Reference solver (Gupta and Nau's simple strategy, at most 2x optimal):
 * put a block straight into its goal place when possible; otherwise move a
 * misplaced clear block to the table.
 */
export function solveBlocks(instance: BlocksInstance): ActionCall[] {
  const on = new Map<string, string>();
  const goalOn = new Map<string, string>();
  for (const s of instance.start)
    s.forEach((b, i) => on.set(b, i === 0 ? TABLE : (s[i - 1] as string)));
  for (const s of instance.goal)
    s.forEach((b, i) => goalOn.set(b, i === 0 ? TABLE : (s[i - 1] as string)));
  const clear = (x: string) => x === TABLE || ![...on.values()].includes(x);
  const wellPlaced = (b: string): boolean => {
    let cur: string | undefined = b;
    for (
      let guard = 0;
      cur !== undefined && cur !== TABLE && guard <= instance.blocks.length;
      guard++
    ) {
      if (on.get(cur) !== goalOn.get(cur)) return false;
      cur = on.get(cur);
    }
    return true;
  };
  const plan: ActionCall[] = [];
  for (let guard = 0; guard < 4 * instance.blocks.length + 4; guard++) {
    const misplaced = instance.blocks.filter((b) => !wellPlaced(b));
    if (misplaced.length === 0) return plan;
    const direct = misplaced.find((b) => {
      const target = goalOn.get(b) as string;
      return (
        clear(b) &&
        clear(target) &&
        (target === TABLE || wellPlaced(target)) &&
        on.get(b) !== target
      );
    });
    if (direct) {
      const target = goalOn.get(direct) as string;
      on.set(direct, target);
      plan.push({ action: "move", args: { block: direct, to: target } });
      continue;
    }
    const toTable = misplaced.find((b) => clear(b) && on.get(b) !== TABLE);
    if (!toTable) return plan;
    on.set(toTable, TABLE);
    plan.push({ action: "move", args: { block: toTable, to: TABLE } });
  }
  return plan;
}

/** Rename every block (for rename-invariance demos and tests). */
export function renameBlocks(
  instance: BlocksInstance,
  mapping: (name: string) => string,
): BlocksInstance {
  return {
    blocks: instance.blocks.map(mapping),
    start: instance.start.map((s) => s.map(mapping)),
    goal: instance.goal.map((s) => s.map(mapping)),
  };
}
