/** Where everything lives on disk, relative to the repository root. */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function findRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

export const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));

export const paths = {
  root: ROOT,
  env: join(ROOT, ".env"),
  suites: join(ROOT, "bench", "suites"),
  suite: (name: string) => join(ROOT, "bench", "suites", name),
  runs: join(ROOT, "bench", "runs"),
  run: (name: string) => join(ROOT, "bench", "runs", name),
  /** Recorded model answers, committed so anyone can replay without a key. */
  cassette: (suite: string) => join(ROOT, "bench", "cassettes", `${suite}.jsonl`),
  home: resolve(process.env["S2RL_HOME"] ?? join(ROOT, ".s2rl")),
  webData: join(ROOT, "apps", "web", "public", "data"),
};
