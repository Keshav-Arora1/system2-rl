#!/usr/bin/env -S npx tsx
/**
 * s2rl: the SYSTEM2-RL command line.
 *   pnpm s2rl doctor
 *   pnpm s2rl solve --domain blocks --level 4 --seed 3 --setup small-search
 *   pnpm s2rl bench run --suite v1 --run pilot --setups big-solo,small-search
 * Run `pnpm s2rl help <command>` for options.
 */
import { Command, Option } from "commander";
import { forkBench } from "@s2rl/domains";
import { loadDotEnv, type CassetteMode } from "@s2rl/llm/node";
import { loadEngine, type BackendChoice } from "@s2rl/relate/node";
import {
  freezeCommand,
  publishCommand,
  reportCommand,
  runCommand,
  verifyCommand,
} from "./commands/bench.ts";
import { doctorCommand } from "./commands/doctor.ts";
import { exportCommand } from "./commands/export.ts";
import { serveCommand } from "./commands/serve.ts";
import { solveCommand } from "./commands/solve.ts";
import { color } from "./format.ts";
import { paths } from "./paths.ts";

// S2RL_NO_DOTENV=1 proves a command works with no keys at all (used to verify replays).
if (process.env["S2RL_NO_DOTENV"] !== "1") loadDotEnv(paths.env);

const program = new Command();
program
  .name("s2rl")
  .description(
    "SYSTEM2-RL: small models propose, Relate checks every move, search keeps the survivors.",
  )
  .addOption(
    new Option("--backend <backend>", "Relate backend")
      .choices(["auto", "wasm", "native"])
      .default("auto"),
  );

const engine = () => loadEngine(program.opts<{ backend: BackendChoice }>().backend);
const list = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const numbers = (v: string) => list(v).map(Number);

program
  .command("doctor")
  .description("check the backend, API key, model limits and fork speed")
  .action(() => doctorCommand(engine()));

program
  .command("serve")
  .description("serve the web app and the model proxy on one local port")
  .option("--port <n>", "port", "8787")
  .action((o: { port: string }) => serveCommand(Number(o.port)));

program
  .command("fork-bench")
  .description("measure how long it takes to evaluate K candidate moves")
  .option("--domain <id>", "domain", "blocks")
  .option("--level <n>", "difficulty level", "6")
  .option("--k <n>", "candidates per round", "5")
  .option("--rounds <n>", "rounds", "40")
  .action((o: { domain: string; level: string; k: string; rounds: string }) => {
    const r = forkBench(engine(), {
      domain: o.domain,
      level: Number(o.level),
      k: Number(o.k),
      rounds: Number(o.rounds),
    });
    console.log(JSON.stringify(r, null, 2));
  });

program
  .command("solve")
  .description("solve one generated problem with one setup and print every move")
  .requiredOption("--domain <id>", "domain id (blocks, hanoi, migrate, desk)")
  .option("--level <n>", "difficulty level", "3")
  .option("--seed <n>", "instance seed", "1")
  .option("--setup <id>", "setup id (see bench/README)", "small-search")
  .option("--trace <file>", "write the event trace as JSONL")
  .option("--skills <file>", "use a skill graph (.rl with the native backend)")
  .option("--replay", "use recorded answers only (no API calls)")
  .action(
    async (o: {
      domain: string;
      level: string;
      seed: string;
      setup: string;
      trace?: string;
      skills?: string;
      replay?: boolean;
    }) => {
      const solved = await solveCommand(engine(), {
        domain: o.domain,
        level: Number(o.level),
        seed: Number(o.seed),
        setup: o.setup,
        mode: (o.replay ? "replay" : "record") as CassetteMode,
        ...(o.trace ? { trace: o.trace } : {}),
        ...(o.skills ? { skills: o.skills } : {}),
      });
      process.exitCode = solved ? 0 : 1;
    },
  );

const bench = program.command("bench").description("frozen benchmark suites and runs");
bench
  .command("freeze")
  .description("generate and freeze a suite, e.g. freeze --suite v1 blocks:3,4,5,6:5")
  .requiredOption("--suite <name>", "suite name")
  .argument("<parts...>", "domain:levels:perLevel")
  .action((parts: string[], o: { suite: string }) => freezeCommand(o.suite, parts));
bench
  .command("verify")
  .requiredOption("--suite <name>", "suite name")
  .action((o: { suite: string }) => {
    process.exitCode = verifyCommand(o.suite) ? 0 : 1;
  });
bench
  .command("run")
  .description("run setups on a suite (resumable; recorded answers are reused)")
  .requiredOption("--suite <name>", "suite name")
  .requiredOption("--run <name>", "run name (output in bench/runs/<name>)")
  .option("--setups <ids>", "comma-separated setup ids", "big-solo,small-solo,small-search")
  .option("--domains <ids>", "only these domains")
  .option("--levels <n,...>", "only these levels")
  .option("--limit <n>", "at most n problems per domain and level")
  .option("--replay", "recorded answers only: no API key needed, no API calls")
  .action(
    async (o: {
      suite: string;
      run: string;
      setups: string;
      domains?: string;
      levels?: string;
      limit?: string;
      replay?: boolean;
    }) => {
      await runCommand(engine(), {
        suite: o.suite,
        run: o.run,
        setups: list(o.setups),
        ...(o.domains ? { domains: list(o.domains) } : {}),
        ...(o.levels ? { levels: numbers(o.levels) } : {}),
        ...(o.limit ? { limit: Number(o.limit) } : {}),
        mode: o.replay ? "replay" : "record",
      });
    },
  );
bench
  .command("report")
  .requiredOption("--run <name>", "run name")
  .option("--order <ids>", "setup order in tables and charts")
  .action((o: { run: string; order?: string }) => {
    reportCommand(o.run, o.order ? list(o.order) : undefined);
  });
program
  .command("export")
  .description(
    "write runs, search trees, rules, the skill graph and example worlds as Relate .rl files",
  )
  .option("--runs <names>", "run names", "ladder,v1-pilot")
  .option("--out <dir>", "output folder", "examples/relate")
  .option(
    "--trees <setups>",
    "setups whose search trees are exported",
    "slm-frontier,moe-frontier,small-search,mid-search",
  )
  .option(
    "--showcase <ids>",
    "suite/problem ids written as worlds",
    "v2/blocks-L6-03,v2/desk-L3-03,v2/migrate-L5-01,v2/hanoi-L3-01",
  )
  .action((o: { runs: string; out: string; trees: string; showcase: string }) =>
    exportCommand(engine(), {
      runs: list(o.runs),
      out: o.out,
      treeSetups: list(o.trees),
      showcase: list(o.showcase),
    }),
  );

bench
  .command("publish")
  .description("copy a run into the web app (apps/web/public/data)")
  .requiredOption("--run <name>", "run name")
  .option("--order <ids>", "setup order in tables and charts")
  .action((o: { run: string; order?: string }) =>
    publishCommand(o.run, o.order ? list(o.order) : undefined),
  );

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error(color.bad(err instanceof Error ? err.message : String(err)));
  process.exitCode = 1;
});
