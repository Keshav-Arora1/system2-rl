/**
 * "Model alone" baselines. The model sees the same rules and state text as
 * the proposer, plans the whole solution in one answer, and Relate judges
 * it move by move. With `retries > 0` the model is told exactly which move
 * broke which rule and may try again (the stronger, fairer baseline).
 */
import {
  addUsage,
  emptyUsage,
  judgePlan,
  parseCall,
  type ActionCall,
  type ModelUsage,
  type PlanVerdict,
  type Problem,
  type WorldRuntime,
} from "@s2rl/engine";
import { extractJson, extractList } from "./json.ts";
import { modelProfile } from "./models.ts";
import { plannerFeedback, plannerMessages } from "./prompts.ts";
import type { ChatClient, ChatMessage, ReasoningEffort } from "./types.ts";
import { usageOf } from "./usage.ts";

export interface PlannerOptions {
  client: ChatClient;
  model: string;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  /** Feedback rounds after a failed plan (0 = one shot). */
  retries?: number;
  sample?: number;
}

export interface PlanAttempt {
  plan: ActionCall[];
  unparsable: string[];
  verdict: PlanVerdict;
  usage: ModelUsage;
  finishReason: string;
}

export interface PlannerResult {
  solved: boolean;
  plan: ActionCall[];
  verdict: PlanVerdict;
  attempts: PlanAttempt[];
  usage: ModelUsage;
}

/**
 * The last numbered list in a text ("1. move D to table" ...), for answers
 * that ignore the JSON instruction.
 */
export function numberedList(text: string): string[] {
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(?:\*\*)?(\d+)[.)](?:\*\*)?\s+(.+?)\s*$/.exec(line);
    if (m) {
      if (m[1] === "1" && current.length > 0) {
        blocks.push(current);
        current = [];
      }
      current.push((m[2] ?? "").replace(/[`*]/g, ""));
    } else if (line.trim() !== "" && current.length > 0 && !/^\s{2,}/.test(line)) {
      blocks.push(current);
      current = [];
    }
  }
  if (current.length > 0) blocks.push(current);
  return blocks[blocks.length - 1] ?? [];
}

export function parsePlan(
  runtime: WorldRuntime,
  text: string,
): { plan: ActionCall[]; unparsable: string[] } {
  const value = extractJson(text, "plan");
  let items: unknown[] = extractList(value, "plan") ?? [];
  const actionNames = new Set(runtime.domain.actions.map((a) => a.name));
  const looksLikeMoves = (list: unknown[]) =>
    list.length > 0 &&
    list.every(
      (it) =>
        (Array.isArray(it) && actionNames.has(String(it[0]))) ||
        (typeof it === "object" && it !== null && !Array.isArray(it)) ||
        typeof it === "string",
    );
  if (!looksLikeMoves(items)) {
    const lines = numberedList(text).filter((l) =>
      actionNames.has(l.split(/[\s(]/)[0]?.toLowerCase() ?? ""),
    );
    if (lines.length > 0) items = lines;
  }
  const plan: ActionCall[] = [];
  const unparsable: string[] = [];
  for (const item of items) {
    const parsed = parseCall(runtime.domain, item);
    if (typeof parsed === "string") {
      unparsable.push(`move ${plan.length + 1} ${JSON.stringify(item).slice(0, 60)}: ${parsed}`);
      break; // a plan is only as good as its first unreadable move
    }
    plan.push(parsed);
  }
  if (items.length === 0) unparsable.push("no plan found in the answer");
  return { plan, unparsable };
}

/** Keep only the final answer when echoing a turn back to a thinking model. */
function finalAnswer(text: string): string {
  const json = extractJson(text, "plan");
  return json === undefined ? text.slice(-2000) : JSON.stringify(json);
}

export async function planWithModel(
  options: PlannerOptions,
  runtime: WorldRuntime,
  problem: Problem,
  signal?: AbortSignal,
): Promise<PlannerResult> {
  const profile = modelProfile(options.model);
  const thinking = options.reasoningEffort !== undefined && options.reasoningEffort !== "none";
  const mode = thinking
    ? profile.recommended.thinking
    : (profile.recommended.instruct ?? profile.recommended.thinking);
  const messages: ChatMessage[] = plannerMessages(runtime.domain, problem);
  const attempts: PlanAttempt[] = [];
  const total = emptyUsage();
  const rounds = 1 + Math.max(0, options.retries ?? 0);

  for (let round = 0; round < rounds; round++) {
    const response = await options.client.complete(
      {
        model: options.model,
        messages,
        temperature: options.temperature ?? mode?.temperature ?? 0.7,
        topP: options.topP ?? mode?.topP ?? 0.95,
        maxTokens: Math.min(options.maxTokens ?? profile.maxOutput, profile.maxOutput),
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        ...(profile.efforts.length > 0 ? { reasoningFormat: "hidden" as const } : {}),
        ...(options.sample !== undefined ? { sample: options.sample } : {}),
      },
      signal ? { signal } : {},
    );
    const usage = usageOf(options.model, response);
    addUsage(total, usage);
    let { plan, unparsable } = parsePlan(runtime, response.text);
    if (plan.length === 0 && response.text.trim().length > 0) {
      // The answer had no readable plan. Ask once, without thinking, to restate it as JSON.
      // This repair call is charged to the setup like any other call.
      const repair = await options.client.complete(
        {
          model: options.model,
          messages: [
            {
              role: "system",
              content:
                'Extract the final plan from the text. Reply with JSON only: {"plan": [["action", "arg1", "arg2"], ...]}. Do not change any move.',
            },
            { role: "user", content: response.text.slice(-6000) },
          ],
          temperature: 0,
          maxTokens: 2048,
          ...(profile.efforts.includes("none")
            ? { reasoningEffort: "none" as const }
            : profile.efforts.includes("low")
              ? { reasoningEffort: "low" as const }
              : {}),
          ...(profile.efforts.length > 0 ? { reasoningFormat: "hidden" as const } : {}),
          ...(options.sample !== undefined ? { sample: options.sample } : {}),
        },
        signal ? { signal } : {},
      );
      addUsage(total, usageOf(options.model, repair));
      ({ plan, unparsable } = parsePlan(runtime, repair.text));
    }
    let verdict = judgePlan(runtime, problem, plan);
    if (unparsable.length > 0 && verdict.solved === false && verdict.failedAt === null) {
      verdict = {
        ...verdict,
        failure: unparsable[0] ?? "unreadable plan",
        failureRule: "unreadable",
      };
    }
    attempts.push({ plan, unparsable, verdict, usage, finishReason: response.finishReason });
    if (verdict.solved || round === rounds - 1) break;
    messages.push({ role: "assistant", content: finalAnswer(response.text) });
    const stateText = runtime.domain.renderState(verdict.replay.final);
    messages.push({
      role: "user",
      content: plannerFeedback(verdict.failure ?? "the goal is not reached", stateText),
    });
  }

  const last = attempts[attempts.length - 1] as PlanAttempt;
  return {
    solved: last.verdict.solved,
    plan: last.plan,
    verdict: last.verdict,
    attempts,
    usage: total,
  };
}
