/** `s2rl solve`: one problem, one setup, printed move by move. */
import { writeFileSync } from "node:fs";
import { getSetup } from "@s2rl/bench";
import { getDomain } from "@s2rl/domains";
import {
  createRng,
  describeReason,
  formatCall,
  LegalRandomProposer,
  search,
  SkillMemory,
  TraceRecorder,
  WorldRuntime,
  ExhaustiveProposer,
  type Problem,
  type Proposer,
} from "@s2rl/engine";
import {
  createChatClient,
  FrontierProposer,
  LlmProposer,
  planWithModel,
  RankProposer,
  type CassetteMode,
} from "@s2rl/llm/node";
import type { GraphEngine } from "@s2rl/relate";
import { color, ms, usd } from "../format.ts";
import { paths } from "../paths.ts";

export interface SolveOptions {
  domain: string;
  level: number;
  seed: number;
  setup: string;
  trace?: string;
  mode: CassetteMode;
  cassette?: string;
  skills?: string;
  quiet?: boolean;
}

export async function solveCommand(engine: GraphEngine, o: SolveOptions): Promise<boolean> {
  const domain = getDomain(o.domain);
  const setup = getSetup(o.setup);
  const runtime = new WorldRuntime(engine, domain);
  const instance = domain.generate(createRng(o.seed), o.level);
  const problem: Problem = {
    id: `${o.domain}-L${o.level}-s${o.seed}`,
    domain: o.domain,
    level: o.level,
    seed: o.seed,
    instance,
  };
  const start = domain.build(instance);
  const log = (s: string) => {
    if (!o.quiet) console.log(s);
  };
  log(
    color.bold(
      `${domain.title} ${problem.id}  setup: ${setup.label}  backend: ${engine.info.backend}`,
    ),
  );
  log(`Goal:  ${domain.describeGoal(instance)}`);
  log(`Start: ${domain.renderState(start)}`);

  const needsModel = setup.model !== undefined;
  const client = needsModel
    ? createChatClient({
        cassette: o.cassette ?? `${paths.home}/cassettes/solve.jsonl`,
        mode: o.mode,
        groq: {
          onWait: (w) => log(color.dim(`  waiting ${ms(w.ms)} for ${w.model} (${w.reason})`)),
        },
      })
    : undefined;

  if (setup.kind !== "search") {
    const r = await planWithModel(
      {
        client: client!,
        model: setup.model!,
        ...(setup.effort ? { reasoningEffort: setup.effort } : {}),
        ...(setup.maxTokens ? { maxTokens: setup.maxTokens } : {}),
        retries: setup.kind === "retry" ? (setup.retries ?? 2) : 0,
      },
      runtime,
      problem,
    );
    r.attempts.forEach((a, i) => {
      log(
        `Attempt ${i + 1}: ${a.plan.length} moves, ${a.usage.outputTokens} output tokens, ${usd(a.usage.costUsd)}`,
      );
      log(`  ${a.plan.map((c) => formatCall(c)).join(" ")}`);
      log(a.verdict.solved ? color.ok("  solved") : color.bad(`  ${a.verdict.failure}`));
    });
    return r.solved;
  }

  let skills: SkillMemory | undefined;
  if (o.skills) {
    skills = new SkillMemory(
      engine.canOpenFiles && o.skills.endsWith(".rl")
        ? engine.openFile(o.skills)
        : engine.openMemory(),
    );
  }
  let proposer: Proposer;
  if (setup.proposer === "random-legal") proposer = new LegalRandomProposer();
  else if (setup.proposer === "exhaustive") proposer = new ExhaustiveProposer();
  else {
    const common = {
      client: client!,
      model: setup.model!,
      ...(setup.effort ? { reasoningEffort: setup.effort } : {}),
      ...(setup.maxTokens ? { maxTokens: setup.maxTokens } : {}),
    };
    proposer =
      setup.proposer === "frontier"
        ? new FrontierProposer(common)
        : setup.proposer === "rank"
          ? new RankProposer(common)
          : new LlmProposer(common);
  }
  const trace = new TraceRecorder();
  const result = await search({
    problem,
    runtime,
    proposer,
    config: { ...setup.search, useSkills: !!skills, recordSkills: !!skills, seed: o.seed },
    ...(skills ? { skills } : {}),
    onEvent: (e) => {
      trace.sink(e);
      if (o.quiet) return;
      if (e.type === "propose")
        console.log(
          color.dim(
            `  node ${e.node}: ${e.usage.calls ? `${e.usage.outputTokens} tokens` : "no model"} -> ${e.calls.map((c) => formatCall(c)).join(", ")}`,
          ),
        );
      if (e.type === "prune")
        console.log(color.bad(`    x ${formatCall(e.call)}  ${describeReason(e.reason)}`));
      if (e.type === "child")
        console.log(
          color.ok(`    + ${formatCall(e.call)}  h=${e.h} fork ${e.forkMs.toFixed(2)}ms`),
        );
      if (e.type === "skill" && e.hit)
        console.log(
          color.ok(`  skill graph hit: ${e.steps} recorded moves, verified=${e.verified}`),
        );
    },
  });
  if (o.trace) writeFileSync(o.trace, trace.toJsonl());
  log("");
  log(
    `${result.solved ? color.ok("solved") : color.bad(`not solved (${result.stopReason})`)} in ${result.plan.length} moves | ` +
      `${result.usage.calls} model calls, ${result.usage.inputTokens + result.usage.outputTokens} tokens, ${usd(result.usage.costUsd)} | ` +
      `${result.stats.forks} forks (${result.stats.forkMsMean.toFixed(2)} ms each), ${Object.values(result.stats.pruned).reduce((a, b) => a + b, 0)} pruned | source: ${result.source ?? "-"}`,
  );
  if (result.solved) log(`Plan: ${result.plan.map((c) => formatCall(c)).join(" ")}`);
  if (skills) {
    const s = skills.stats();
    log(
      color.dim(
        `skill graph: ${s.states} states, ${s.steps} verified moves, ${s.goals} goal states`,
      ),
    );
    skills.db.close();
  }
  return result.solved;
}
