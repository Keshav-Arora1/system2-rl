/**
 * Proposers suggest the next moves. The search does not care where moves come
 * from: a language model, a random sampler, or an exhaustive enumerator all
 * implement the same interface. That is what makes fair controls possible.
 */
import type { WorldRuntime } from "./runtime.ts";
import type {
  ActionCall,
  ActionSpec,
  DomainSpec,
  PruneReason,
  Rng,
  WorldSnapshot,
} from "./types.ts";
import { emptyUsage, type ModelUsage } from "./usage.ts";

export interface ProposalRequest {
  domain: DomainSpec;
  goalText: string;
  state: WorldSnapshot;
  depth: number;
  /** Moves from the start to this state. */
  path: ActionCall[];
  /** Moves already explored from this state (they survived). */
  tried: ActionCall[];
  /** Exact keys of the states on the path from the start to here (to hide moves that go back). */
  pathKeys?: ReadonlySet<string>;
  /** Moves already rejected from this state, with the reason in plain words. */
  rejected: Array<{ call: ActionCall; why: string }>;
  /** How many moves to suggest. */
  k: number;
  /** Moves the skill graph has seen succeed from this state. */
  hints: ActionCall[];
  /**
   * Set on a retry when the previous answer at this node could not be read,
   * so the model is told what went wrong (and the request differs from the
   * last one, so a recorded answer is not simply replayed).
   */
  feedback?: string;
  runtime: WorldRuntime;
  rng: Rng;
  signal?: AbortSignal;
}

export interface Proposal {
  /** Parsed moves, best first. They may be illegal; the rules decide. */
  calls: ActionCall[];
  /**
   * Moves the proposer already ran through the rules and rejected before
   * choosing (frontier mode). The search records them as rejections, so
   * the trace shows what Relate removed before the model saw the list.
   */
  screened?: Array<{ call: ActionCall; reason: PruneReason }>;
  /** Items the proposer returned that could not be read as moves. */
  unparsable: string[];
  usage: ModelUsage;
  raw?: string;
  note?: string;
}

export interface Proposer {
  /** Stable id used in traces and reports, e.g. `llm:openai/gpt-oss-20b`. */
  readonly id: string;
  propose(request: ProposalRequest): Promise<Proposal>;
}

function groundings(
  domain: DomainSpec,
  spec: ActionSpec,
  state: WorldSnapshot,
  cap: number,
): ActionCall[] {
  let partial: Array<Record<string, string | number>> = [{}];
  for (const param of spec.params) {
    if (param.type !== "key") return [];
    const options = state.nodes
      .filter((n) => !param.label || n.labels.includes(param.label))
      .map((n) => n.key);
    const next: Array<Record<string, string | number>> = [];
    for (const args of partial) {
      for (const key of options) {
        next.push({ ...args, [param.name]: key });
        if (next.length >= cap) break;
      }
      if (next.length >= cap) break;
    }
    partial = next;
  }
  void domain;
  return partial.map((args) => ({ action: spec.name, args }));
}

/**
 * Control: samples K moves uniformly from every type-correct grounding,
 * legal or not. It knows nothing about the goal or the rules, so it measures
 * what search plus pruning achieves without any model.
 */
export class RandomProposer implements Proposer {
  readonly id = "random";
  async propose(req: ProposalRequest): Promise<Proposal> {
    const pool = req.domain.actions.flatMap((spec) =>
      groundings(req.domain, spec, req.state, 5000),
    );
    const calls = req.rng.shuffle([...pool]).slice(0, req.k);
    return {
      calls,
      unparsable: [],
      usage: emptyUsage(),
      note: `sampled ${calls.length} of ${pool.length} groundings`,
    };
  }
}

/**
 * Control: samples K moves uniformly from the LEGAL moves (via each action's
 * `enumerate` query). It knows the rules but has no judgment about the goal.
 */
export class LegalRandomProposer implements Proposer {
  readonly id = "random-legal";
  async propose(req: ProposalRequest): Promise<Proposal> {
    const legal = req.runtime.legalCalls(req.state, true);
    const calls = req.rng.shuffle([...legal]).slice(0, req.k);
    return {
      calls,
      unparsable: [],
      usage: emptyUsage(),
      note: `sampled ${calls.length} of ${legal.length} legal moves`,
    };
  }
}

/** Returns every legal move. With a wide beam this turns the search into breadth-first search. */
export class ExhaustiveProposer implements Proposer {
  readonly id = "exhaustive";
  async propose(req: ProposalRequest): Promise<Proposal> {
    const calls = req.runtime.legalCalls(req.state, false);
    return { calls, unparsable: [], usage: emptyUsage(), note: `${calls.length} legal moves` };
  }
}

/** Test helper: moves come from a function. */
export class ScriptedProposer implements Proposer {
  readonly id: string;
  readonly #fn: (req: ProposalRequest) => ActionCall[];
  constructor(fn: (req: ProposalRequest) => ActionCall[], id = "scripted") {
    this.#fn = fn;
    this.id = id;
  }
  async propose(req: ProposalRequest): Promise<Proposal> {
    return { calls: this.#fn(req), unparsable: [], usage: emptyUsage() };
  }
}
