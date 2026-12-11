/**
 * Zero-downtime migration: upgrade a fleet of services to target versions,
 * one deploy at a time, without ever breaking a running dependency.
 *
 * Each version SERVES some API versions of its own service and NEEDS API
 * versions of other services. After every deploy, every running version's
 * needs must be served by what is running (the `deps-satisfied` invariant).
 * Policies forbid rollbacks and deploying versions with an open CVE. The
 * classic way through is expand/contract: ship a version that serves both
 * old and new APIs, move the callers, then drop the old API.
 *
 * Graph:
 *   (:Service)-[:HAS]->(:Version)   (:Service)-[:RUNS]->(:Version)   (:Service)-[:TARGET]->(:Version)
 *   (:Service)-[:OWNS]->(:Api)      (:Version)-[:SERVES]->(:Api)     (:Version)-[:NEEDS]->(:Api)
 */
import type { ActionCall, DomainSpec, Rng, WorldSnapshot } from "@s2rl/engine";

export interface MigrateVersion {
  n: number;
  serves: number[];
  /** dependency service name -> API version needed */
  needs: Record<string, number>;
  cve?: boolean;
}

export interface MigrateService {
  name: string;
  versions: MigrateVersion[];
  start: number;
  target: number;
}

export interface MigrateInstance {
  services: MigrateService[];
}

const vkey = (service: string, n: number) => `${service}@${n}`;
const akey = (service: string, v: number) => `${service}/v${v}`;

export const migrate: DomainSpec<MigrateInstance> = {
  id: "migrate",
  title: "Zero-downtime migration",
  summary:
    "Upgrade every service to its target version, one deploy at a time, so that every running service always has the API versions it needs.",
  identityProps: ["name"],
  actions: [
    {
      name: "deploy",
      summary: "Replace the running version of a service with another of its versions.",
      params: [
        { name: "service", type: "key", label: "Service", doc: "the service to deploy" },
        {
          name: "version",
          type: "key",
          label: "Version",
          doc: "a version of that service, like auth@2",
        },
      ],
      pre: [
        {
          id: "version-of-service",
          kind: "precondition",
          text: "A service can only run its own versions.",
          cypher: `MATCH (s:Service {key: $service}), (v:Version {key: $version}) WHERE NOT EXISTS { (s)-[:HAS]->(v) }
RETURN v.key + ' is not a version of ' + s.key AS violation`,
        },
        {
          id: "no-rollback",
          kind: "policy",
          text: "Rollbacks are not allowed: never deploy an older version than the one running.",
          cypher: `MATCH (s:Service {key: $service})-[:RUNS]->(cur:Version), (v:Version {key: $version}) WHERE v.n < cur.n
RETURN s.key + ' runs ' + cur.key + '; ' + v.key + ' would be a rollback' AS violation`,
        },
        {
          id: "no-cve",
          kind: "policy",
          text: "Never deploy a version with an open security advisory (CVE).",
          cypher: `MATCH (v:Version {key: $version}) WHERE v.cve = true RETURN v.key + ' has an open CVE' AS violation`,
        },
      ],
      effect: [
        `MATCH (s:Service {key: $service})-[r:RUNS]->() DELETE r`,
        `MATCH (s:Service {key: $service}), (v:Version {key: $version}) CREATE (s)-[:RUNS]->(v)`,
      ],
      enumerate: `MATCH (s:Service)-[:HAS]->(v:Version) WHERE NOT EXISTS { (s)-[:RUNS]->(v) }
RETURN s.key AS service, v.key AS version ORDER BY service, version`,
    },
  ],
  invariants: [
    {
      id: "deps-satisfied",
      kind: "invariant",
      text: "After every deploy, each running version's needed APIs must be served by the running version of their owner.",
      cypher: `MATCH (s:Service)-[:RUNS]->(:Version)-[:NEEDS]->(api:Api)<-[:OWNS]-(owner:Service)
WHERE NOT EXISTS { (owner)-[:RUNS]->(:Version)-[:SERVES]->(api) }
RETURN s.key + ' needs ' + api.key + ', which ' + owner.key + ' would not serve' AS violation`,
    },
    {
      id: "one-running-version",
      kind: "invariant",
      text: "Every service runs exactly one version.",
      cypher: `MATCH (s:Service) WITH s, COUNT { (s)-[:RUNS]->() } AS c WHERE c <> 1
RETURN s.key + ' runs ' + toString(c) + ' versions' AS violation`,
    },
  ],
  goal: {
    cypher: `MATCH (s:Service)-[:TARGET]->(t:Version)
RETURN count(*) AS total, sum(CASE WHEN EXISTS { (s)-[:RUNS]->(t) } THEN 1 ELSE 0 END) AS met`,
  },
  heuristic: {
    // Version steps still to go; overshooting a target is a dead end (no rollbacks), so it costs a lot.
    cypher: `MATCH (s:Service)-[:RUNS]->(c:Version), (s)-[:TARGET]->(t:Version)
RETURN sum(CASE WHEN c.n > t.n THEN 50 WHEN c.n < t.n THEN t.n - c.n ELSE 0 END) AS h`,
    fn: migrateHeuristic,
  },
  mutable: { rels: ["RUNS"] },
  levels: [
    { level: 1, label: "3 services" },
    { level: 2, label: "4 services" },
    { level: 3, label: "5 services" },
    { level: 4, label: "6 services" },
    { level: 5, label: "8 services" },
  ],
  build: buildMigrate,
  describeGoal: (instance) => {
    const targets = instance.services.map((s) => vkey(s.name, s.target)).join(", ");
    return `Deploy every service to its target (${targets}) without ever breaking a running dependency. Catalog: ${catalog(instance)}`;
  },
  renderState: (world) => {
    const runs = world.rels
      .filter((r) => r.type === "RUNS")
      .map((r) => r.to)
      .sort();
    return `Running now: ${runs.join(", ")}.`;
  },
  generate: generateMigrate,
  reference: (instance) => solveMigrate(instance),
};

/** One line per version: what it serves, what it needs, and CVE flags. */
export function catalog(instance: MigrateInstance): string {
  return instance.services
    .map((s) => {
      const versions = s.versions.map((v) => {
        const needs = Object.entries(v.needs).map(([d, a]) => akey(d, a));
        return `${vkey(s.name, v.n)} serves ${v.serves.map((a) => `v${a}`).join("+")}${needs.length ? ` needs ${needs.join("+")}` : ""}${v.cve ? " (CVE)" : ""}`;
      });
      return `${s.name}: ${versions.join("; ")}.`;
    })
    .join(" ");
}

export function buildMigrate(instance: MigrateInstance): WorldSnapshot {
  const nodes: WorldSnapshot["nodes"] = [];
  const rels: WorldSnapshot["rels"] = [];
  const apis = new Set<string>();
  for (const s of instance.services) {
    nodes.push({ key: s.name, labels: ["Service"], props: { name: s.name } });
    for (const v of s.versions) {
      nodes.push({
        key: vkey(s.name, v.n),
        labels: ["Version"],
        props: { n: v.n, cve: v.cve === true },
      });
      rels.push({ type: "HAS", from: s.name, to: vkey(s.name, v.n), props: {} });
      for (const a of v.serves) {
        apis.add(akey(s.name, a));
        rels.push({ type: "SERVES", from: vkey(s.name, v.n), to: akey(s.name, a), props: {} });
      }
      for (const [dep, a] of Object.entries(v.needs)) {
        apis.add(akey(dep, a));
        rels.push({ type: "NEEDS", from: vkey(s.name, v.n), to: akey(dep, a), props: {} });
      }
    }
    rels.push({ type: "RUNS", from: s.name, to: vkey(s.name, s.start), props: {} });
    rels.push({ type: "TARGET", from: s.name, to: vkey(s.name, s.target), props: {} });
  }
  for (const key of [...apis].sort()) {
    const [owner, v] = key.split("/v");
    nodes.push({ key, labels: ["Api"], props: { v: Number(v) } });
    rels.push({ type: "OWNS", from: owner as string, to: key, props: {} });
  }
  return { nodes, rels };
}

export function migrateHeuristic(world: WorldSnapshot): number {
  const n = new Map<string, number>();
  for (const node of world.nodes)
    if (node.labels.includes("Version")) n.set(node.key, Number(node.props["n"]));
  const runs = new Map<string, string>();
  const target = new Map<string, string>();
  for (const r of world.rels) {
    if (r.type === "RUNS") runs.set(r.from, r.to);
    else if (r.type === "TARGET") target.set(r.from, r.to);
  }
  let h = 0;
  for (const [service, t] of target) {
    const c = n.get(runs.get(service) ?? "") ?? 0;
    const tn = n.get(t) ?? 0;
    if (c > tn) h += 50;
    else if (c < tn) h += tn - c;
  }
  return h;
}

// ---------- simulation, solver, generator ----------

type State = number[];

/** Plain-code mirror of the rules, used by the reference solver (tests check it agrees with Cypher). */
export function legalState(instance: MigrateInstance, state: State): boolean {
  const running = new Map(
    instance.services.map((s, i) => [s.name, s.versions.find((v) => v.n === state[i])]),
  );
  for (const s of instance.services) {
    const v = running.get(s.name);
    if (!v) return false;
    for (const [dep, api] of Object.entries(v.needs)) {
      const depVersion = running.get(dep);
      if (!depVersion || !depVersion.serves.includes(api)) return false;
    }
  }
  return true;
}

/** Breadth-first search over version vectors: the shortest valid deploy sequence, or null. */
export function solveMigrate(instance: MigrateInstance, maxStates = 400_000): ActionCall[] | null {
  const start = instance.services.map((s) => s.start);
  const goal = instance.services.map((s) => s.target).join(",");
  if (start.join(",") === goal) return [];
  const prev = new Map<string, { from: string; call: ActionCall }>();
  const seen = new Set<string>([start.join(",")]);
  let frontier: State[] = [start];
  while (frontier.length > 0 && seen.size < maxStates) {
    const next: State[] = [];
    for (const state of frontier) {
      for (let i = 0; i < instance.services.length; i++) {
        const s = instance.services[i] as MigrateService;
        for (const v of s.versions) {
          if (v.n === state[i] || v.n < (state[i] as number) || v.cve) continue;
          const cand = [...state];
          cand[i] = v.n;
          const key = cand.join(",");
          if (seen.has(key) || !legalState(instance, cand)) continue;
          seen.add(key);
          prev.set(key, {
            from: state.join(","),
            call: { action: "deploy", args: { service: s.name, version: vkey(s.name, v.n) } },
          });
          if (key === goal) {
            const plan: ActionCall[] = [];
            for (let k = key; prev.has(k); k = (prev.get(k) as { from: string }).from)
              plan.push((prev.get(k) as { call: ActionCall }).call);
            return plan.reverse();
          }
          next.push(cand);
        }
      }
    }
    frontier = next;
  }
  return null;
}

const SERVICE_NAMES = [
  "auth",
  "ledger",
  "catalog",
  "orders",
  "payments",
  "search",
  "notify",
  "gateway",
  "profile",
  "shipping",
  "inventory",
  "reports",
];

export function serviceCount(level: number): number {
  return [3, 4, 5, 6, 8][level - 1] ?? 3 + level;
}

/**
 * Random fleets with expand/contract upgrades. Version k of a service serves
 * API k and usually k-1 (the bridge); some versions are breaking and serve
 * only k. Callers' needs rise with their own version. Every generated
 * instance is solved by BFS; unsolvable or trivial draws are rejected.
 */
export function generateMigrate(rng: Rng, level: number): MigrateInstance {
  const n = serviceCount(level);
  for (let attempt = 0; attempt < 400; attempt++) {
    const names = rng.shuffle([...SERVICE_NAMES]).slice(0, n);
    const top = names.map(() => 3 + (rng.next() < 0.4 ? 1 : 0));
    // Sometimes a version beyond the target exists: deploying it is a dead end (no rollbacks).
    const target = top.map((t) => (t === 4 && rng.next() < 0.4 ? 3 : t));
    const deps = names.map((_, i) => {
      if (i === 0) return [] as number[];
      const count = Math.min(i, rng.next() < 0.45 ? 2 : 1);
      return rng.shuffle(Array.from({ length: i }, (_, j) => j)).slice(0, count);
    });
    const services: MigrateService[] = names.map((name, i) => {
      const t = top[i] as number;
      const versions: MigrateVersion[] = [];
      for (let k = 1; k <= t; k++) {
        // Version k serves API k and (as a bridge) API k-1; the last version may drop the bridge.
        const contract = k === t && k > 1 && rng.next() < 0.3;
        const serves = k === 1 || contract ? [k] : [k - 1, k];
        const needs: Record<string, number> = {};
        for (const d of deps[i] as number[]) {
          // Needs rise with the caller's version and never exceed the dependency's target.
          needs[names[d] as string] = Math.min(
            target[d] as number,
            Math.max(1, k - (rng.next() < 0.3 ? 1 : 0)),
          );
        }
        versions.push({ n: k, serves, needs });
      }
      return { name, versions, start: 1, target: target[i] as number };
    });
    // A CVE on a bridge version: the next version gets a wider window, so the plan must jump over it.
    for (const s of services) {
      if (s.target >= 3 && rng.next() < 0.35) {
        const k = 2 + rng.int(s.target - 2);
        const cve = s.versions[k - 1] as MigrateVersion;
        const next = s.versions[k] as MigrateVersion;
        cve.cve = true;
        next.serves = [...new Set([k - 1, ...next.serves])].sort((a, b) => a - b);
      }
    }
    const instance: MigrateInstance = { services };
    if (
      !legalState(
        instance,
        services.map((s) => s.start),
      )
    )
      continue;
    if (
      !legalState(
        instance,
        services.map((s) => s.target),
      )
    )
      continue;
    const plan = solveMigrate(instance);
    if (plan && plan.length >= n) return instance;
  }
  throw new Error(`could not generate a solvable migration at level ${level}`);
}
