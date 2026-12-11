/**
 * `s2rl export`: write the benchmark as Relate stores that anyone can open
 * with the `relate` CLI, the Python package or an agent over MCP:
 *
 *   traces.rl  every run, its search tree, every rejected move, and the rule
 *              that rejected it (rules are nodes, so "which rule cut what" is
 *              one MATCH)
 *   skills.rl  the skill graph learned from every solved task
 *   worlds/    one start world per domain, to run the rules by hand
 *
 * Needs the native backend (the WebAssembly build cannot write files).
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { loadSuite, readResults, type RunRecord } from "@s2rl/bench";
import { DOMAINS, getDomain } from "@s2rl/domains";
import {
  formatCall,
  loadSnapshot,
  SkillMemory,
  TraceRecorder,
  WorldRuntime,
  type DomainSpec,
  type Problem,
  type SearchEvent,
  type WorldSnapshot,
} from "@s2rl/engine";
import type { GraphDb, GraphEngine, Params } from "@s2rl/relate";
import { color } from "../format.ts";
import { paths } from "../paths.ts";

/** Pseudo-rules for failures that are not a Cypher rule, so every failure links to a Rule node. */
const PSEUDO_RULES = [
  {
    key: "bad-args",
    kind: "shape",
    text: "The move named something that does not exist, or its arguments did not fit the action.",
  },
  {
    key: "unknown-action",
    kind: "shape",
    text: "The move used an action this world does not have.",
  },
  {
    key: "goal-not-reached",
    kind: "goal",
    text: "Every move was legal, but the goal did not hold at the end.",
  },
  { key: "unreadable", kind: "format", text: "The answer contained no readable plan." },
  { key: "cycle", kind: "search", text: "The move returned to a state already on this path." },
  {
    key: "duplicate",
    kind: "search",
    text: "The move reached a state already reached at least as cheaply.",
  },
  { key: "engine-error", kind: "engine", text: "The engine could not evaluate the move." },
];

function batches<T>(rows: T[], size = 400): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

function write(
  db: GraphDb,
  cypher: string,
  rows: Array<Record<string, unknown>>,
  extra: Params = {},
): void {
  for (const chunk of batches(rows)) db.run(cypher, { ...extra, rows: chunk as never });
}

function freshFile(engine: GraphEngine, path: string): GraphDb {
  if (existsSync(path)) rmSync(path, { recursive: true, force: true });
  return engine.openFile(path);
}

function ruleRows(): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const [id, spec] of Object.entries(DOMAINS)) {
    const domain = spec as unknown as DomainSpec<unknown>;
    const seen = new Set<string>();
    for (const rule of [...domain.actions.flatMap((a) => a.pre), ...domain.invariants]) {
      const key = `${id}:${rule.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        key,
        id: rule.id,
        domain: id,
        kind: rule.kind,
        text: rule.text,
        cypher: rule.cypher,
      });
    }
    for (const p of PSEUDO_RULES)
      rows.push({
        key: `${id}:${p.key}`,
        id: p.key,
        domain: id,
        kind: p.kind,
        text: p.text,
        cypher: "",
      });
  }
  return rows;
}

export interface ExportOptions {
  runs: string[];
  out: string;
  /** Setups whose full search trees are exported (others get outcome nodes only). */
  treeSetups: string[];
  showcase: string[];
}

export function exportCommand(engine: GraphEngine, o: ExportOptions): void {
  if (!engine.canOpenFiles) {
    throw new Error(
      "Exporting .rl files needs the native Relate backend. Run with --backend native (and RELATE_LIB if the prebuilt library does not load).",
    );
  }
  mkdirSync(o.out, { recursive: true });
  const records: Array<RunRecord & { runName: string; suite: string }> = [];
  for (const run of o.runs) {
    const meta = JSON.parse(readFileSync(join(paths.run(run), "run.json"), "utf8")) as {
      suite: string;
    };
    for (const r of readResults(paths.run(run)))
      records.push({ ...r, runName: run, suite: meta.suite });
  }
  const problems = new Map<string, Problem>();
  for (const suite of new Set(records.map((r) => r.suite))) {
    for (const p of loadSuite(paths.suite(suite))) problems.set(`${suite}/${p.id}`, p);
  }

  // ---------- traces.rl ----------
  const traces = freshFile(engine, join(o.out, "traces.rl"));
  traces.run("CREATE CONSTRAINT run_key IF NOT EXISTS FOR (r:Run) REQUIRE r.key IS UNIQUE");
  traces.run("CREATE CONSTRAINT node_key IF NOT EXISTS FOR (n:SearchNode) REQUIRE n.key IS UNIQUE");
  traces.run("CREATE CONSTRAINT rule_key IF NOT EXISTS FOR (r:Rule) REQUIRE r.key IS UNIQUE");
  traces.run("CREATE INDEX run_problem IF NOT EXISTS FOR (r:Run) ON (r.problem)");
  write(
    traces,
    "UNWIND $rows AS r CREATE (:Rule {key: r.key, id: r.id, domain: r.domain, kind: r.kind, text: r.text, cypher: r.cypher})",
    ruleRows(),
  );

  const runRows = records.map((r) => ({
    key: `${r.runName}/${r.setup}/${r.problemId}`,
    run: r.runName,
    suite: r.suite,
    setup: r.setup,
    label: r.setupLabel,
    problem: r.problemId,
    domain: r.domain,
    level: r.level,
    solved: r.solved,
    planLength: r.planLength,
    referenceLength: r.referenceLength ?? -1,
    calls: r.usage.calls,
    inputTokens: r.usage.inputTokens,
    outputTokens: r.usage.outputTokens,
    model: r.model ?? "none",
    stopReason: r.stopReason,
    forks: r.stats?.forks ?? 0,
    plan: r.plan.map((c) => formatCall(c)),
  }));
  write(traces, "UNWIND $rows AS r CREATE (x:Run) SET x = r", runRows);

  // Answers of models alone: the plan and, when it failed, the rule it broke.
  const plans = records
    .filter((r) => !r.trace)
    .map((r) => ({
      run: `${r.runName}/${r.setup}/${r.problemId}`,
      moves: r.plan.map((c) => formatCall(c)),
      failure: r.failure ?? "",
      rule: r.failureRule ? `${r.domain}:${r.failureRule}` : "",
    }));
  write(
    traces,
    `UNWIND $rows AS r MATCH (run:Run {key: r.run})
CREATE (run)-[:ANSWERED]->(p:Plan {moves: r.moves, failure: r.failure})
WITH p, r WHERE r.rule <> ''
MATCH (rule:Rule {key: r.rule}) CREATE (p)-[:BROKE]->(rule)`,
    plans,
  );

  // Search trees: nodes, moves, rejections linked to the rule that made them.
  let nodes = 0;
  let cuts = 0;
  for (const r of records) {
    if (!r.trace || !o.treeSetups.includes(r.setup)) continue;
    const file = join(paths.run(r.runName), r.trace);
    if (!existsSync(file)) continue;
    const events = TraceRecorder.fromJsonl(readFileSync(file, "utf8")) as SearchEvent[];
    const runKey = `${r.runName}/${r.setup}/${r.problemId}`;
    const nodeRows: Array<Record<string, unknown>> = [];
    const moveRows: Array<Record<string, unknown>> = [];
    const cutRows: Array<Record<string, unknown>> = [];
    const parent = new Map<number, number>();
    let solvedLeaf: number | null = null;
    for (const e of events) {
      if (e.type === "start")
        nodeRows.push({
          key: `${runKey}#${e.root}`,
          id: e.root,
          depth: 0,
          h: e.status.h,
          done: e.status.done,
          move: "start",
        });
      if (e.type === "child") {
        parent.set(e.child, e.node);
        nodeRows.push({
          key: `${runKey}#${e.child}`,
          id: e.child,
          depth: e.depth,
          h: e.h,
          done: e.done,
          move: formatCall(e.call),
        });
        moveRows.push({
          from: `${runKey}#${e.node}`,
          to: `${runKey}#${e.child}`,
          move: formatCall(e.call),
          rank: e.rank,
          ms: Math.round(e.ms * 1000) / 1000,
        });
        if (e.done) solvedLeaf = e.child;
      }
      if (e.type === "prune") {
        const rule = "ruleId" in e.reason ? e.reason.ruleId : e.reason.kind;
        const why = "ruleId" in e.reason ? e.reason.violations.join("; ") : e.reason.detail;
        cutRows.push({
          node: `${runKey}#${e.node}`,
          move: formatCall(e.call),
          rule: `${r.domain}:${rule}`,
          kind: e.reason.kind,
          why,
        });
      }
    }
    const onPath = new Set<number>();
    for (let n: number | undefined = solvedLeaf ?? undefined; n !== undefined; n = parent.get(n))
      onPath.add(n);
    for (const row of nodeRows) row["onPath"] = onPath.has(row["id"] as number);
    write(
      traces,
      "UNWIND $rows AS r MATCH (run:Run {key: $run}) CREATE (n:SearchNode {key: r.key, id: r.id, depth: r.depth, h: r.h, done: r.done, move: r.move, onPath: r.onPath})-[:IN]->(run)",
      nodeRows,
      { run: runKey },
    );
    write(
      traces,
      "MATCH (run:Run {key: $run}), (root:SearchNode {key: $root}) CREATE (run)-[:STARTS_AT]->(root)",
      [{}],
      { run: runKey, root: `${runKey}#0` },
    );
    write(
      traces,
      "UNWIND $rows AS r MATCH (a:SearchNode {key: r.from}), (b:SearchNode {key: r.to}) CREATE (a)-[:MOVE {move: r.move, rank: r.rank, ms: r.ms}]->(b)",
      moveRows,
    );
    write(
      traces,
      `UNWIND $rows AS r MATCH (n:SearchNode {key: r.node})
CREATE (n)-[:CUT]->(x:Rejection {move: r.move, kind: r.kind, why: r.why})
WITH x, r MATCH (rule:Rule {key: r.rule}) CREATE (x)-[:BY]->(rule)`,
      cutRows,
    );
    nodes += nodeRows.length;
    cuts += cutRows.length;
  }
  traces.close();
  console.log(
    color.ok(
      `traces.rl: ${runRows.length} runs, ${nodes} search nodes, ${cuts} rejected moves, linked to their rules`,
    ),
  );

  // ---------- skills.rl ----------
  const skillsDb = freshFile(engine, join(o.out, "skills.rl"));
  const memory = new SkillMemory(skillsDb);
  const runtimes = new Map<string, WorldRuntime>();
  let recorded = 0;
  const seenPlans = new Set<string>();
  for (const r of records) {
    if (!r.solved || r.plan.length === 0) continue;
    const problem = problems.get(`${r.suite}/${r.problemId}`);
    if (!problem) continue;
    const id = `${r.suite}/${r.problemId}:${JSON.stringify(r.plan)}`;
    if (seenPlans.has(id)) continue;
    seenPlans.add(id);
    let runtime = runtimes.get(problem.domain);
    if (!runtime) {
      runtime = new WorldRuntime(engine, getDomain(problem.domain));
      runtimes.set(problem.domain, runtime);
    }
    const start = runtime.domain.build(problem.instance);
    const replay = runtime.replay(start, r.plan, true);
    if (!replay.solved) continue;
    memory.recordPath(
      runtime.domain,
      [start, ...replay.steps.map((s) => s.after as WorldSnapshot)],
      r.plan,
    );
    recorded++;
  }
  const stats = memory.stats();
  skillsDb.close();
  console.log(
    color.ok(
      `skills.rl: ${recorded} verified solutions, ${stats.states} states, ${stats.steps} verified moves, ${stats.goals} goal states`,
    ),
  );

  // ---------- worlds/ ----------
  mkdirSync(join(o.out, "worlds"), { recursive: true });
  for (const key of o.showcase) {
    const [suite, problemId] = key.split("/") as [string, string];
    const problem =
      problems.get(`${suite}/${problemId}`) ??
      loadSuite(paths.suite(suite)).find((p) => p.id === problemId);
    if (!problem) {
      console.log(color.warn(`skipped ${key}: not in suite ${suite}`));
      continue;
    }
    const world = getDomain(problem.domain).build(problem.instance);
    const db = freshFile(engine, join(o.out, "worlds", `${problemId}.rl`));
    loadSnapshot(db, world);
    db.close();
    console.log(
      color.ok(
        `worlds/${problemId}.rl: ${world.nodes.length} nodes, ${world.rels.length} relationships`,
      ),
    );
  }
}
