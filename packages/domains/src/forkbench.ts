/**
 * Fork micro-benchmark: how long does it take to evaluate K candidate moves
 * (preconditions in the parent, then one fork per surviving candidate)?
 * Used by `s2rl fork-bench` and the web app's Fork lab, so the numbers in
 * the README come from code anyone can run.
 */
import { createRng, WorldRuntime, type ActionCall, type DomainSpec } from "@s2rl/engine";
import type { GraphEngine } from "@s2rl/relate";
import { getDomain } from "./registry.ts";

export interface ForkBenchResult {
  backend: string;
  domain: string;
  level: number;
  nodes: number;
  rels: number;
  k: number;
  rounds: number;
  /** Wall time to evaluate all K candidates, per round. */
  p50Ms: number;
  p90Ms: number;
  /** Time per fork (load + effects + checks + read), averaged. */
  perForkMs: number;
  /** Time to reject an illegal candidate (precondition only), averaged. */
  perRejectMs: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] as number;
}

export function forkBench(
  engine: GraphEngine,
  options: { domain?: string; level?: number; k?: number; rounds?: number; seed?: number } = {},
): ForkBenchResult {
  const domainId = options.domain ?? "blocks";
  const domain = getDomain(domainId) as DomainSpec<unknown>;
  const level = options.level ?? 6;
  const k = options.k ?? 5;
  const rounds = options.rounds ?? 30;
  const rng = createRng(options.seed ?? 42);
  const instance = domain.generate(rng, level);
  const world = domain.build(instance);
  const runtime = new WorldRuntime(engine, domain);
  const legal = runtime.legalCalls(world);
  if (legal.length === 0)
    throw new Error(`fork-bench: no legal moves in ${domainId} level ${level}`);
  const candidates: ActionCall[] = Array.from(
    { length: k },
    (_, i) => legal[i % legal.length] as ActionCall,
  );
  const illegal: ActionCall = { action: domain.actions[0]?.name ?? "noop", args: {} };

  // Warm up plan caches and the database pool.
  for (let i = 0; i < 3; i++) runtime.expand(world, candidates);

  const times: number[] = [];
  let forkTotal = 0;
  let forks = 0;
  for (let i = 0; i < rounds; i++) {
    const t0 = globalThis.performance.now();
    const verdicts = runtime.expand(world, candidates);
    times.push(globalThis.performance.now() - t0);
    for (const v of verdicts) {
      if (v.ok) {
        forkTotal += v.timing.forkMs + v.timing.effectMs + v.timing.readMs;
        forks++;
      }
    }
  }
  let rejectTotal = 0;
  for (let i = 0; i < rounds; i++) {
    const [v] = runtime.expand(world, [illegal]);
    rejectTotal += v?.timing.totalMs ?? 0;
  }
  runtime.dispose();
  times.sort((a, b) => a - b);
  return {
    backend: engine.info.backend,
    domain: domainId,
    level,
    nodes: world.nodes.length,
    rels: world.rels.length,
    k,
    rounds,
    p50Ms: percentile(times, 0.5),
    p90Ms: percentile(times, 0.9),
    perForkMs: forks > 0 ? forkTotal / forks : 0,
    perRejectMs: rejectTotal / rounds,
  };
}
