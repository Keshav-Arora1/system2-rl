/**
 * Rank mode: Relate enumerates the legal moves (each action's `enumerate`
 * query), and the model only picks the K most promising by number.
 * The model can no longer propose an illegal move, and its answer is a few
 * tokens long. Useful for tiny models and tight token budgets.
 */
import {
  callId,
  formatCall,
  type ActionCall,
  type Proposal,
  type ProposalRequest,
  type Proposer,
} from "@s2rl/engine";
import { extractJson, extractList } from "./json.ts";
import { modelProfile } from "./models.ts";
import { domainBrief } from "./prompts.ts";
import type { ChatClient, ChatMessage, ReasoningEffort } from "./types.ts";
import { usageOf } from "./usage.ts";

export interface RankProposerOptions {
  client: ChatClient;
  model: string;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  maxTokens?: number;
  /** Show at most this many legal moves (the rest are cut, listed last). */
  maxChoices?: number;
  sample?: number;
}

export function rankMessages(req: ProposalRequest, choices: ActionCall[]): ChatMessage[] {
  const { domain, k } = req;
  const spec = (c: ActionCall) => domain.actions.find((a) => a.name === c.action);
  const numbered = choices.map((c, i) => `${i + 1}) ${formatCall(c, spec(c))}`).join("\n");
  const system = [
    domainBrief(domain),
    "",
    `Every move listed is legal. Pick the ${k} moves that best progress toward the goal, best first. Reply with JSON only: {"pick": [<number>, ...]}`,
  ].join("\n");
  const lines = [
    `Goal: ${req.goalText}`,
    `Now: ${domain.renderState(req.state)}`,
    `Legal moves:\n${numbered}`,
  ];
  if (req.tried.length > 0)
    lines.push(
      `Already explored from here: ${req.tried.map((c) => formatCall(c, spec(c))).join(", ")}`,
    );
  lines.push(`Pick ${k}.`);
  return [
    { role: "system", content: system },
    { role: "user", content: lines.join("\n") },
  ];
}

export class RankProposer implements Proposer {
  readonly id: string;
  readonly #o: RankProposerOptions;

  constructor(options: RankProposerOptions) {
    this.#o = options;
    this.id = `rank:${options.model}${options.reasoningEffort ? `@${options.reasoningEffort}` : ""}`;
  }

  async propose(req: ProposalRequest): Promise<Proposal> {
    const o = this.#o;
    const tried = new Set(req.tried.map(callId));
    const legal = req.runtime.legalCalls(req.state).filter((c) => !tried.has(callId(c)));
    const choices = legal.slice(0, o.maxChoices ?? 60);
    if (choices.length <= req.k) {
      return {
        calls: choices,
        unparsable: [],
        usage: { ...usageOf(o.model, emptyResponse(o.model)), calls: 0 },
        note: "no choice needed",
      };
    }
    const profile = modelProfile(o.model);
    const response = await o.client.complete(
      {
        model: o.model,
        messages: rankMessages(req, choices),
        temperature:
          o.temperature ??
          profile.recommended.instruct?.temperature ??
          profile.recommended.thinking?.temperature ??
          0.6,
        maxTokens: Math.min(o.maxTokens ?? 1024, profile.maxOutput),
        ...(o.reasoningEffort ? { reasoningEffort: o.reasoningEffort } : {}),
        ...(profile.efforts.length > 0 ? { reasoningFormat: "hidden" as const } : {}),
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
      const call = Number.isInteger(n) ? choices[n - 1] : undefined;
      if (call && !calls.includes(call)) calls.push(call);
      else unparsable.push(`pick ${JSON.stringify(p)} is not on the list`);
    }
    if (calls.length === 0) unparsable.push(`no picks found in: ${response.text.slice(0, 120)}`);
    return {
      calls: calls.slice(0, req.k),
      unparsable,
      usage: usageOf(o.model, response),
      raw: response.text,
    };
  }
}

function emptyResponse(model: string) {
  return {
    text: "",
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    model,
    finishReason: "skipped",
    latencyMs: 0,
    cached: false,
  };
}
