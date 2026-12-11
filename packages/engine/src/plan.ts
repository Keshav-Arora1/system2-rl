/**
 * Judging complete plans (the "model alone" baselines). A plan is solved
 * only if every move passes every rule AND the goal holds at the end. The
 * report says exactly which move broke which rule, in plain words.
 */
import { describeReason, formatCall } from "./calls.ts";
import type { ReplayResult, WorldRuntime } from "./runtime.ts";
import type { ActionCall, Problem } from "./types.ts";

export interface PlanVerdict {
  solved: boolean;
  valid: boolean;
  /** Moves applied before the first failure (or all of them). */
  executed: number;
  length: number;
  cost: number;
  failedAt: number | null;
  /** e.g. `step 4 move(A, B): You can only move a block with nothing on top of it.` */
  failure: string | null;
  failureRule: string | null;
  goalMet: number;
  goalTotal: number;
  replay: ReplayResult;
}

export function judgePlan(
  runtime: WorldRuntime,
  problem: Problem,
  plan: ActionCall[],
): PlanVerdict {
  const start = runtime.domain.build(problem.instance);
  const replay = runtime.replay(start, plan);
  let failure: string | null = null;
  let failureRule: string | null = null;
  if (replay.failedAt !== null && replay.failure) {
    const step = replay.steps[replay.failedAt];
    const spec = step ? runtime.action(step.call.action) : undefined;
    failure = `step ${replay.failedAt + 1} ${step ? formatCall(step.call, spec) : "?"}: ${describeReason(replay.failure)}`;
    failureRule = "ruleId" in replay.failure ? replay.failure.ruleId : replay.failure.kind;
  } else if (!replay.solved) {
    failure = `all ${plan.length} moves are legal, but the goal is not reached (${replay.status.met}/${replay.status.total} goal facts hold)`;
    failureRule = "goal-not-reached";
  }
  return {
    solved: replay.solved,
    valid: replay.valid,
    executed: replay.failedAt ?? plan.length,
    length: plan.length,
    cost: replay.cost,
    failedAt: replay.failedAt,
    failure,
    failureRule,
    goalMet: replay.status.met,
    goalTotal: replay.status.total,
    replay,
  };
}
