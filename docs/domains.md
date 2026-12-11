# The worlds, and how to add one

A world (domain) is one TypeScript object, a `DomainSpec`, in `packages/domains/src/<name>/index.ts`. It holds the graph model, the actions with their Cypher rules and effects, the goal, an instance generator and a reference solver. The engine, the search, the benchmark and the web app work with any domain unchanged.

## The four worlds

| World | What the model has to do | What makes it hard for a small model | Rules |
|---|---|---|---|
| Blocks World (`blocks`) | rearrange 6 to 14 blocks into goal stacks | long plans; must track which blocks are clear | block and target must be clear; one support; no loops |
| Support desk (`desk`) | resolve 1 to 4 refund tickets with 7 tools | policy order: identity before lookup, approval over $200, cancel shipped orders before refunding, confirm before closing | 11 rules, 6 of them company policies |
| Zero-downtime migration (`migrate`) | upgrade 3 to 8 services one deploy at a time | every running caller must keep the API versions it needs; no rollbacks; skip versions with a CVE | dependency invariant, rollback and CVE policies |
| Tower of Hanoi (`hanoi`) | move 3 to 6 disks | plans of 7 to 63 moves; never a larger disk on a smaller one | smaller-on-larger, one support |

Search with no model already solves every migration task in suite v2, so migration does not show what a model adds. It is kept because it is a realistic tool-orchestration world and because the README reports it.

## Adding a world in 15 minutes

Here is a small complete example: a robot that must deliver parcels between rooms, never carrying more than its capacity.

```ts
// packages/domains/src/courier/index.ts
import type { DomainSpec } from "@s2rl/engine";

export interface CourierInstance {
  rooms: string[];
  doors: Array<[string, string]>;
  parcels: Array<{ key: string; at: string; to: string }>;
  start: string;
  capacity: number;
}

export const courier: DomainSpec<CourierInstance> = {
  id: "courier",
  title: "Courier",
  summary: "Deliver every parcel to its room. The robot carries at most a few parcels at once.",
  identityProps: ["name"],
  actions: [
    {
      name: "go",
      summary: "Walk through a door to a neighboring room.",
      params: [{ name: "to", type: "key", label: "Room", doc: "the room to walk into" }],
      pre: [
        {
          id: "door-exists",
          kind: "precondition",
          text: "You can only walk into a room connected to yours by a door.",
          cypher: `MATCH (:Robot)-[:AT]->(here:Room), (there:Room {key: $to})
WHERE NOT EXISTS { (here)-[:DOOR]-(there) }
RETURN 'no door from ' + here.key + ' to ' + there.key AS violation`,
        },
      ],
      effect: [`MATCH (r:Robot)-[a:AT]->() DELETE a`, `MATCH (r:Robot), (t:Room {key: $to}) CREATE (r)-[:AT]->(t)`],
      enumerate: `MATCH (:Robot)-[:AT]->(:Room)-[:DOOR]-(t:Room) RETURN DISTINCT t.key AS to`,
    },
    {
      name: "pick",
      summary: "Pick up a parcel in the current room.",
      params: [{ name: "parcel", type: "key", label: "Parcel", doc: "the parcel" }],
      pre: [
        {
          id: "parcel-here",
          kind: "precondition",
          text: "You can only pick up a parcel in your room.",
          cypher: `MATCH (p:Parcel {key: $parcel})-[:IN]->(room), (:Robot)-[:AT]->(here)
WHERE room <> here RETURN p.key + ' is in ' + room.key AS violation`,
        },
      ],
      effect: [`MATCH (p:Parcel {key: $parcel})-[i:IN]->() DELETE i`, `MATCH (p:Parcel {key: $parcel}), (r:Robot) CREATE (p)-[:IN]->(r)`],
      enumerate: `MATCH (:Robot)-[:AT]->(here)<-[:IN]-(p:Parcel) RETURN p.key AS parcel`,
    },
    // a "drop" action follows the same pattern
  ],
  invariants: [
    {
      id: "capacity",
      kind: "policy",
      text: "The robot never carries more parcels than its capacity.",
      cypher: `MATCH (r:Robot)<-[:IN]-(p:Parcel) WITH r, count(p) AS n WHERE n > r.capacity
RETURN 'carrying ' + toString(n) + ' parcels, capacity ' + toString(r.capacity) AS violation`,
    },
  ],
  goal: {
    cypher: `MATCH (p:Parcel)-[:GOAL_IN]->(g) RETURN count(p) AS total,
sum(CASE WHEN EXISTS { (p)-[:IN]->(g) } THEN 1 ELSE 0 END) AS met`,
  },
  mutable: { rels: ["AT", "IN"] },
  // build, describeGoal, renderState, generate, levels, reference: see the other domains
} as DomainSpec<CourierInstance>;
```

Then:

1. Write `build` (instance to graph), `describeGoal` and `renderState` (compact text for prompts), a seeded `generate`, `levels`, and a `reference` solver. The generator should reject unsolvable draws by running the reference solver.
2. Register it in `packages/domains/src/registry.ts`.
3. Run `pnpm test`. The contract tests check generation, that reference plans pass every rule, and that `enumerate` never misses a legal move. The consistency tests check that forks with the `mutable` declaration give the same results as full copies.
4. Add a `rules.test.ts` case for each policy, proving it fires with its own id.
5. Freeze a new suite and run the no-model controls first: `pnpm s2rl bench freeze --suite v3 courier:1,2,3:10`, then `pnpm s2rl bench run --suite v3 --run courier --setups heuristic,random-legal`.

## Rules of thumb

- Rule text is what models see. Write it as one plain sentence, and keep it true to the Cypher.
- Violation strings are what people see. Make them name the objects ("B is on top of A").
- Put derived facts that a person would look at into `renderState` (for example, which blocks are clear). Every setup sees the same text, so this helps baselines equally.
- If a no-op move is harmless, do not forbid it with a rule. Judging full plans strictly on it would punish models alone unfairly; inside search it is pruned as a cycle anyway.
