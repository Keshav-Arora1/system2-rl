/**
 * Everything a search does is an event. The UI animates traces, the bench
 * stores them, and tests assert on them. Events are plain JSON.
 */
import type { WorldStatus } from "./runtime.ts";
import type { ActionCall, PruneReason, WorldSnapshot } from "./types.ts";
import type { ModelUsage } from "./usage.ts";

export type StopReason =
  | "solved"
  | "exhausted"
  | "max-expansions"
  | "max-forks"
  | "max-depth"
  | "timeout"
  | "max-cost"
  | "aborted"
  | "error";

export type SolutionSource = "search" | "skill" | "mixed";

export type SearchEventBody =
  | {
      type: "start";
      problemId: string;
      domain: string;
      strategy: string;
      proposer: string;
      k: number;
      beamWidth: number;
      root: number;
      rootKey: string;
      status: WorldStatus;
      state?: WorldSnapshot;
    }
  | { type: "expand"; node: number; depth: number; attempt: number }
  | {
      type: "propose";
      node: number;
      calls: ActionCall[];
      hints: number;
      unparsable: string[];
      usage: ModelUsage;
      ms: number;
      note?: string;
    }
  | {
      type: "prune";
      node: number;
      call: ActionCall;
      reason: PruneReason;
      ms: number;
      /** True when the move was removed before the model was asked (frontier mode). */
      screened?: boolean;
    }
  | {
      type: "child";
      node: number;
      child: number;
      call: ActionCall;
      key: string;
      depth: number;
      g: number;
      h: number;
      met: number;
      total: number;
      done: boolean;
      rank: number;
      forkMs: number;
      ms: number;
      state?: WorldSnapshot;
    }
  | { type: "select"; depth: number; beam: number[]; reserve: number }
  | {
      type: "skill";
      node: number;
      hit: boolean;
      steps: number;
      verified: boolean;
      calls?: ActionCall[];
    }
  | { type: "solved"; node: number; plan: ActionCall[]; cost: number; source: SolutionSource }
  | { type: "stop"; reason: StopReason; detail?: string };

export type SearchEvent = SearchEventBody & {
  /** Order of emission, from 0. */
  seq: number;
  /** Milliseconds since the search started. */
  at: number;
};

export type EventSink = (event: SearchEvent) => void;

/** Collects events in memory; `toJsonl()` writes the standard trace format. */
export class TraceRecorder {
  readonly events: SearchEvent[] = [];
  readonly sink: EventSink = (event) => {
    this.events.push(event);
  };

  toJsonl(): string {
    return `${this.events.map((e) => JSON.stringify(e)).join("\n")}\n`;
  }

  static fromJsonl(text: string): SearchEvent[] {
    return text
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as SearchEvent);
  }
}
