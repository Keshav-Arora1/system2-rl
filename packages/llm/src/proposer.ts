/**
 * The model-backed proposer: one chat request returns K candidate moves.
 * It never decides legality. Bad moves are fine; Relate rejects them for free.
 */
import {
  parseCall,
  type ActionCall,
  type Proposal,
  type ProposalRequest,
  type Proposer,
} from "@s2rl/engine";
import { extractJson, extractList } from "./json.ts";
import { modelProfile } from "./models.ts";
import { proposerMessages } from "./prompts.ts";
import type { ChatClient, ReasoningEffort } from "./types.ts";
import { usageOf } from "./usage.ts";

export interface LlmProposerOptions {
  client: ChatClient;
  model: string;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  topP?: number;
  /** Includes hidden reasoning tokens for thinking models. */
  maxTokens?: number;
  /** Ask the provider for a JSON object (default true). */
  json?: boolean;
  /** Distinguish repeated benchmark trials in the cassette. */
  sample?: number;
}

export class LlmProposer implements Proposer {
  readonly id: string;
  readonly #o: LlmProposerOptions;

  constructor(options: LlmProposerOptions) {
    this.#o = options;
    this.id = `llm:${options.model}${options.reasoningEffort ? `@${options.reasoningEffort}` : ""}`;
  }

  async propose(req: ProposalRequest): Promise<Proposal> {
    const o = this.#o;
    const profile = modelProfile(o.model);
    const mode =
      o.reasoningEffort && o.reasoningEffort !== "none"
        ? profile.recommended.thinking
        : profile.recommended.instruct;
    const response = await o.client.complete(
      {
        model: o.model,
        messages: proposerMessages(req),
        temperature: o.temperature ?? mode?.temperature ?? 0.7,
        topP: o.topP ?? mode?.topP ?? 0.9,
        maxTokens: Math.min(o.maxTokens ?? 1536, profile.maxOutput),
        ...(o.reasoningEffort ? { reasoningEffort: o.reasoningEffort } : {}),
        ...(profile.efforts.length > 0 ? { reasoningFormat: "hidden" as const } : {}),
        json: o.json ?? profile.jsonMode,
        ...(o.sample !== undefined ? { sample: o.sample } : {}),
      },
      req.signal ? { signal: req.signal } : {},
    );
    const value = extractJson(response.text, "moves");
    const items = extractList(value, "moves") ?? [];
    const calls: ActionCall[] = [];
    const unparsable: string[] = [];
    for (const item of items) {
      const parsed = parseCall(req.domain, item);
      if (typeof parsed === "string")
        unparsable.push(`${JSON.stringify(item).slice(0, 80)}: ${parsed}`);
      else calls.push(parsed);
    }
    if (items.length === 0)
      unparsable.push(`no moves found in: ${response.text.slice(0, 160).replace(/\s+/g, " ")}`);
    return {
      calls: calls.slice(0, Math.max(req.k, 1)),
      unparsable,
      usage: usageOf(o.model, response),
      raw: response.text,
      ...(response.finishReason === "length" ? { note: "model hit its token limit" } : {}),
    };
  }
}
