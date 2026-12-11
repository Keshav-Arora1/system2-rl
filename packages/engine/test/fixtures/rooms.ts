/**
 * A tiny test world: an agent walks through doors between rooms to reach a
 * goal room. Some doors are locked (precondition) and some rooms are unsafe
 * (policy). Small enough to reason about by hand, rich enough to exercise
 * every part of the engine.
 */
import type { DomainSpec, WorldSnapshot } from "../../src/index.ts";

export interface RoomsInstance {
  rooms: string[];
  doors: Array<[string, string, { locked?: boolean }?]>;
  unsafe: string[];
  start: string;
  goal: string;
}

export const rooms: DomainSpec<RoomsInstance> = {
  id: "rooms",
  title: "Rooms",
  summary: "Walk through doors to the goal room.",
  identityProps: ["name"],
  actions: [
    {
      name: "go",
      summary: "Walk through an unlocked door to a neighboring room.",
      params: [{ name: "to", type: "key", label: "Room", doc: "the room to walk into" }],
      pre: [
        {
          id: "door-exists",
          kind: "precondition",
          text: "You can only walk into a room connected to yours by a door.",
          cypher: `MATCH (:Agent)-[:AT]->(here:Room), (there:Room {key: $to})
WHERE NOT EXISTS { (here)-[:DOOR]-(there) }
RETURN 'no door from ' + here.key + ' to ' + there.key AS violation`,
        },
        {
          id: "door-unlocked",
          kind: "precondition",
          text: "Locked doors cannot be opened.",
          cypher: `MATCH (:Agent)-[:AT]->(here:Room)-[d:DOOR]-(there:Room {key: $to})
WHERE d.locked = true AND NOT EXISTS { (here)-[:DOOR {locked: false}]-(there) }
RETURN 'the door to ' + there.key + ' is locked' AS violation`,
        },
      ],
      effect: [
        `MATCH (a:Agent)-[r:AT]->() DELETE r`,
        `MATCH (a:Agent), (t:Room {key: $to}) CREATE (a)-[:AT]->(t)`,
      ],
      enumerate: `MATCH (:Agent)-[:AT]->(here:Room)-[:DOOR]-(there:Room) RETURN DISTINCT there.key AS to ORDER BY to`,
    },
  ],
  invariants: [
    {
      id: "stay-safe",
      kind: "policy",
      text: "Never enter an unsafe room.",
      cypher: `MATCH (:Agent)-[:AT]->(r:Room {unsafe: true}) RETURN r.key + ' is unsafe' AS violation`,
    },
  ],
  goal: {
    cypher: `MATCH (a:Agent)-[:GOAL_AT]->(g:Room)
RETURN count(g) AS total, sum(CASE WHEN EXISTS { (a)-[:AT]->(g) } THEN 1 ELSE 0 END) AS met`,
  },
  build(instance): WorldSnapshot {
    return {
      nodes: [
        { key: "agent", labels: ["Agent"], props: { name: "agent" } },
        ...instance.rooms.map((r) => ({
          key: r,
          labels: ["Room"],
          props: { name: r, unsafe: instance.unsafe.includes(r) },
        })),
      ],
      rels: [
        { type: "AT", from: "agent", to: instance.start, props: {} },
        { type: "GOAL_AT", from: "agent", to: instance.goal, props: {} },
        ...instance.doors.map(([a, b, opts]) => ({
          type: "DOOR",
          from: a,
          to: b,
          props: { locked: opts?.locked ?? false },
        })),
      ],
    };
  },
  describeGoal: (i) => `Reach room ${i.goal}.`,
  renderState: (w) => `Agent is in ${w.rels.find((r) => r.type === "AT")?.to ?? "?"}.`,
  generate: () => line(5),
  levels: [{ level: 1, label: "line" }],
};

/** r0 - r1 - ... - r(n-1), start r0, goal r(n-1). */
export function line(n: number): RoomsInstance {
  const names = Array.from({ length: n }, (_, i) => `r${i}`);
  return {
    rooms: names,
    doors: names.slice(1).map((r, i) => [names[i] as string, r] as [string, string]),
    unsafe: [],
    start: names[0] as string,
    goal: names[n - 1] as string,
  };
}

/** A small maze with a locked shortcut and an unsafe detour. */
export function maze(): RoomsInstance {
  return {
    rooms: ["hall", "lab", "vault", "pit", "office", "exit"],
    doors: [
      ["hall", "lab"],
      ["hall", "pit"],
      ["pit", "exit"],
      ["lab", "vault", { locked: true }],
      ["lab", "office"],
      ["office", "exit"],
      ["vault", "exit"],
    ],
    unsafe: ["pit"],
    start: "hall",
    goal: "exit",
  };
}
