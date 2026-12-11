/**
 * Moving worlds in and out of Relate.
 *
 * Loading uses ONE Cypher statement: nodes are created from `$nodes`, then
 * relationships are wired by array index (`xs[r.fi]`), which avoids a MATCH
 * per relationship. On the WebAssembly build this loads a 30-node world in
 * about 2.7 ms (measured), which is what makes per-candidate forks affordable.
 */
import type { GraphDb } from "@s2rl/relate";
import { sha256Hex, stableStringify } from "./hash.ts";
import type { NodeRecord, PropValue, RelRecord, WorldSnapshot } from "./types.ts";

export const LOAD_WORLD_CYPHER = `UNWIND $nodes AS n
CREATE (x:$(n.labels)) SET x = n.props
WITH collect(x) AS xs
UNWIND $rels AS r
WITH xs[r.fi] AS a, xs[r.ti] AS b, r
CREATE (a)-[y:$(r.type)]->(b) SET y = r.props
RETURN count(y) AS rels`;

const LOAD_NODES_ONLY_CYPHER = `UNWIND $nodes AS n CREATE (x:$(n.labels)) SET x = n.props`;

const READ_NODES_CYPHER = `MATCH (n) RETURN n.key AS key, labels(n) AS labels, properties(n) AS props ORDER BY key`;
const READ_RELS_CYPHER = `MATCH (a)-[r]->(b) RETURN type(r) AS type, a.key AS from, b.key AS to, properties(r) AS props ORDER BY from, type, to`;

/** Throws a descriptive error when a snapshot is malformed. */
export function assertValidSnapshot(world: WorldSnapshot): void {
  const keys = new Set<string>();
  for (const node of world.nodes) {
    if (typeof node.key !== "string" || node.key.length === 0) {
      throw new Error(`Every node needs a non-empty string key (got ${JSON.stringify(node.key)}).`);
    }
    if (keys.has(node.key)) throw new Error(`Duplicate node key "${node.key}".`);
    if (node.labels.length === 0) throw new Error(`Node "${node.key}" has no label.`);
    keys.add(node.key);
  }
  for (const rel of world.rels) {
    if (!keys.has(rel.from))
      throw new Error(`Relationship ${rel.type} starts at unknown node "${rel.from}".`);
    if (!keys.has(rel.to))
      throw new Error(`Relationship ${rel.type} ends at unknown node "${rel.to}".`);
  }
}

/** Load a snapshot into an empty database. */
export function loadSnapshot(db: GraphDb, world: WorldSnapshot): void {
  if (world.nodes.length === 0) return;
  const index = new Map<string, number>();
  const nodes = world.nodes.map((node, i) => {
    index.set(node.key, i);
    return { labels: node.labels, props: { ...node.props, key: node.key } };
  });
  if (world.rels.length === 0) {
    db.run(LOAD_NODES_ONLY_CYPHER, { nodes });
    return;
  }
  const rels = world.rels.map((rel) => {
    const fi = index.get(rel.from);
    const ti = index.get(rel.to);
    if (fi === undefined || ti === undefined) {
      throw new Error(`Relationship ${rel.type} ${rel.from}->${rel.to} references a missing node.`);
    }
    return { fi, ti, type: rel.type, props: rel.props };
  });
  db.run(LOAD_WORLD_CYPHER, { nodes, rels });
}

/** Read the whole world back as a deterministic snapshot (sorted nodes and relationships). */
export function readSnapshot(db: GraphDb): WorldSnapshot {
  const nodeRows = db.run<{ key: string; labels: string[]; props: Record<string, PropValue> }>(
    READ_NODES_CYPHER,
  ).rows;
  const nodes: NodeRecord[] = nodeRows.map((row) => {
    const props: Record<string, PropValue> = { ...row.props };
    delete props["key"];
    return { key: row.key, labels: [...row.labels].sort(), props };
  });
  const relRows = db.run<{
    type: string;
    from: string;
    to: string;
    props: Record<string, PropValue>;
  }>(READ_RELS_CYPHER).rows;
  const rels: RelRecord[] = relRows.map((row) => ({
    type: row.type,
    from: row.from,
    to: row.to,
    props: { ...row.props },
  }));
  return normalizeSnapshot({ nodes, rels });
}

/** Sort nodes, labels and relationships so equal worlds are equal values. */
export function normalizeSnapshot(world: WorldSnapshot): WorldSnapshot {
  const nodes = world.nodes
    .map((n) => ({ key: n.key, labels: [...n.labels].sort(), props: n.props }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const rels = [...world.rels].sort((a, b) => {
    const ka = `${a.from}\u0000${a.type}\u0000${a.to}\u0000${stableStringify(a.props)}`;
    const kb = `${b.from}\u0000${b.type}\u0000${b.to}\u0000${stableStringify(b.props)}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return { nodes, rels };
}

/**
 * Exact state key: identical worlds (names included) get identical keys.
 * Used for cycle detection and transposition checks during search.
 */
export function exactKey(world: WorldSnapshot): string {
  const n = normalizeSnapshot(world);
  return sha256Hex(stableStringify(n)).slice(0, 32);
}

export function cloneSnapshot(world: WorldSnapshot): WorldSnapshot {
  return structuredClone(world);
}

/** Small structural diff for traces and the UI: which relationships appeared or vanished. */
export function diffSnapshots(
  before: WorldSnapshot,
  after: WorldSnapshot,
): {
  added: RelRecord[];
  removed: RelRecord[];
  changedNodes: string[];
} {
  const relId = (r: RelRecord) => `${r.from}|${r.type}|${r.to}|${stableStringify(r.props)}`;
  const beforeRels = new Map(before.rels.map((r) => [relId(r), r]));
  const afterRels = new Map(after.rels.map((r) => [relId(r), r]));
  const added = [...afterRels.entries()].filter(([id]) => !beforeRels.has(id)).map(([, r]) => r);
  const removed = [...beforeRels.entries()].filter(([id]) => !afterRels.has(id)).map(([, r]) => r);
  const beforeNodes = new Map(before.nodes.map((n) => [n.key, stableStringify(n)]));
  const changedNodes = after.nodes
    .filter((n) => beforeNodes.get(n.key) !== stableStringify(n))
    .map((n) => n.key);
  return { added, removed, changedNodes };
}

/** Convenience lookups used by domains when rendering prompts. */
export function relsOfType(world: WorldSnapshot, type: string): RelRecord[] {
  return world.rels.filter((r) => r.type === type);
}

export function nodesWithLabel(world: WorldSnapshot, label: string): NodeRecord[] {
  return world.nodes.filter((n) => n.labels.includes(label));
}
