/**
 * Frontier mode: the "lossless one-step frontier" for small models.
 *
 * Before the model is asked anything, Relate enumerates every legal move,
 * runs each one in a fork, and drops moves that return to a state already on
 * the path. The model then sees ALL remaining moves, each with what it leads
 * to (goal facts holding, estimated moves left), and only has to pick K by
 * number. It cannot propose an illegal move and does not need to simulate
 * the rules in its head, which is exactly what small models are bad at.
 *
 * A move that reaches the goal is returned directly, without a model call.
 */
import {
  callId,
  formatCall,
  type ActionCall,
  type Proposal,
  type ProposalRequest,
  type Proposer,
  type PruneReason,
  type Survivor,
} from "@s2rl/engine";
import { extractJson, extractList } from "./json.ts";
import { modelProfile } from "./models.ts";
import { domainBrief } from "./prompts.ts";
import type { ChatClient, ChatMessage, ReasoningEffort } from "./types.ts";
import { usageOf } from "./usage.ts";

export interface FrontierProposerOptions {
  client: ChatClient;
  model: string;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  maxTokens?: number;
  /** Most moves shown at once (best by heuristic first). */
  maxChoices?: number;
  sample?: number;
}

export interface FrontierChoice {
  call: ActionCall;
  verdict: Survivor;
}

/** Every legal, non-backtracking move from the current state, evaluated in forks. */
export function frontier(req: ProposalRequest): FrontierChoice[] {
  return screen(req).choices;
}

/** The frontier plus every candidate that was removed, with the reason. */
export function screen(req: ProposalRequest): {
  choices: FrontierChoice[];
  screened: Array<{ call: ActionCall; reason: PruneReason }>;
} {
  const candidates = req.runtime.legalCalls(req.state, false);
  const tried = new Set(req.tried.map(callId));
  const choices: FrontierChoice[] = [];
  const screened: Array<{ call: ActionCall; reason: PruneReason }> = [];
  for (const v of req.runtime.expand(req.state, candidates)) {
    if (!v.ok) {
      screened.push({ call: v.call, reason: v.reason });
      continue;
    }
    if (tried.has(callId(v.call))) continue;
    if (req.pathKeys?.has(v.key)) {
      screened.push({
        call: v.call,
        reason: {
          kind: "cycle",
          detail: `${formatCall(v.call)} returns to an earlier state on this path.`,
        },
      });
      continue;
    }
    choices.push({ call: v.call, verdict: v });
  }
  return { choices, screened };
}

export function frontierMessages(
  req: ProposalRequest,
  choices: FrontierChoice[],
  now: { met: number; total: number; h: number },
): ChatMessage[] {
  const { domain, k } = req;
  const spec = (c: ActionCall) => domain.actions.find((a) => a.name === c.action);
  // Without the domain heuristic, only goal facts are shown: the model must judge the rest itself.
  const withEstimate = req.runtime.usesHeuristic;
  const lines = choices.map((c, i) => {
    const v = c.verdict;
    if (!withEstimate) {
      const delta =
        v.met > now.met ? "  (+1 goal fact)" : v.met < now.met ? "  (breaks a goal fact)" : "";
      return `${i + 1}) ${formatCall(c.call, spec(c.call))} -> goal facts ${v.met}/${v.total}${delta}`;
    }
    const delta = v.h < now.h ? "  (progress)" : v.h > now.h ? "  (moves away)" : "";
    return `${i + 1}) ${formatCall(c.call, spec(c.call))} -> goal facts ${v.met}/${v.total}, about ${v.h} moves left${delta}`;
  });
  const system = [
    domainBrief(domain),
    "",
    "Relate already tried every move listed below in a copy of the world: all of them are legal, and each line says what it leads to.",
    withEstimate
      ? `Pick the ${k} moves most likely to reach the goal soonest, best first. "About N moves left" is only an estimate: sometimes a move that does not make progress now is needed to unblock a later one.`
      : `Pick the ${k} moves most likely to reach the goal soonest, best first. A move that adds no goal fact now may still be needed to unblock a later one.`,
    'Reply with JSON only: {"pick": [<number>, ...]}',
  ].join("\n");
  const user = [
    `Goal: ${req.goalText}`,
    `Now: ${domain.renderState(req.state)}`,
    withEstimate
      ? `Progress now: goal facts ${now.met}/${now.total}, about ${now.h} moves left.`
      : `Progress now: goal facts ${now.met}/${now.total}.`,
    `Moves:\n${lines.join("\n")}`,
    ...(req.tried.length > 0
      ? [`Already explored from here: ${req.tried.map((c) => formatCall(c, spec(c))).join(", ")}`]
      : []),
    `Pick ${k}.`,
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export class FrontierProposer implements Proposer {
  readonly id: string;
  readonly #o: FrontierProposerOptions;

  constructor(options: FrontierProposerOptions) {
    this.#o = options;
    this.id = `frontier:${options.model}${options.reasoningEffort ? `@${options.reasoningEffort}` : ""}`;
  }

  async propose(req: ProposalRequest): Promise<Proposal> {
    const o = this.#o;
    const screened = screen(req);
    const all = screened.choices.sort((a, b) => a.verdict.h - b.verdict.h);
    const none = {
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
      latencyMs: 0,
      cacheHits: 0,
    };
    const winner = all.find((c) => c.verdict.done);
    if (winner)
      return {
        calls: [winner.call],
        screened: screened.screened,
        unparsable: [],
        usage: none,
        note: "a legal move reaches the goal; no model call needed",
      };
    if (all.length <= req.k)
      return {
        calls: all.map((c) => c.call),
        screened: screened.screened,
        unparsable: [],
        usage: none,
        note: `only ${all.length} moves left to choose from`,
      };

    const choices = all.slice(0, o.maxChoices ?? 40);
    const status = req.runtime.status(req.state);
    const profile = modelProfile(o.model);
    const mode =
      o.reasoningEffort && o.reasoningEffort !== "none"
        ? profile.recommended.thinking
        : profile.recommended.instruct;
    const response = await o.client.complete(
      {
        model: o.model,
        messages: frontierMessages(req, choices, status),
        temperature: o.temperature ?? mode?.temperature ?? 0.6,
        topP: mode?.topP ?? 0.95,
        maxTokens: Math.min(o.maxTokens ?? 256, profile.maxOutput),
        ...(o.reasoningEffort ? { reasoningEffort: o.reasoningEffort } : {}),
        ...(profile.efforts.length > 0 && profile.provider === "groq"
          ? { reasoningFormat: "hidden" as const }
          : {}),
        json: profile.jsonMode,
        ...(o.sample !== undefined ? { sample: o.sample } : {}),
      },
      req.signal ? { signal: req.signal } : {},
    );
    const value = extractJson(response.text, "pick");
    const picks = (extractList(value, "pick") ?? []).flat();
    const calls: ActionCall[] = [];
    const unparsable: string[] = [];
    for (const p of picks) {
      const n = typeof p === "number" ? p : Number(String(p).replace(/\D+/g, ""));
      const c = Number.isInteger(n) ? choices[n - 1] : undefined;
      if (c && !calls.includes(c.call)) calls.push(c.call);
      else unparsable.push(`pick ${JSON.stringify(p)} is not on the list`);
    }
    if (calls.length === 0) {
      unparsable.push(`no picks found in: ${response.text.slice(0, 120)}`);
    }
    return {
      calls: calls.slice(0, req.k),
      screened: screened.screened,
      unparsable,
      usage: usageOf(o.model, response),
      raw: response.text,
    };
  }
}
