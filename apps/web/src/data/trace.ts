/**
 * Turns a flat event trace into what the UI draws at time t: the search
 * tree, the world of the focused node, the ledger, and the latest rejection.
 * Pure functions only, so it is easy to test and cheap to recompute.
 */
import {
  emptyUsage,
  addUsage,
  type ActionCall,
  type ModelUsage,
  type PruneReason,
  type SearchEvent,
  type WorldSnapshot,
} from "@s2rl/engine";

export interface TreeNode {
  id: number;
  parent: number | null;
  call: ActionCall | null;
  depth: number;
  h: number;
  done: boolean;
  state: WorldSnapshot | null;
  pruned: Array<{ call: ActionCall; reason: PruneReason; seq: number }>;
  bornAt: number;
}

export interface Frame {
  t: number;
  nodes: Map<number, TreeNode>;
  focus: number;
  path: number[];
  solved: boolean;
  solvedPlan: ActionCall[] | null;
  usage: ModelUsage;
  forks: number;
  forkMsTotal: number;
  prunedByRule: Map<string, number>;
  lastPrune: { node: number; call: ActionCall; reason: PruneReason } | null;
  skillHit: boolean;
  stop: string | null;
}

export function ruleLabel(reason: PruneReason): string {
  return "ruleId" in reason ? reason.ruleId : reason.kind;
}

/** Build the frame after applying events[0..t] (inclusive). */
export function frameAt(events: SearchEvent[], t: number): Frame {
  const nodes = new Map<number, TreeNode>();
  const usage = emptyUsage();
  const prunedByRule = new Map<string, number>();
  let focus = 0;
  let forks = 0;
  let forkMsTotal = 0;
  let lastPrune: Frame["lastPrune"] = null;
  let solved = false;
  let solvedPlan: ActionCall[] | null = null;
  let skillHit = false;
  let stop: string | null = null;
  let doneNode: number | null = null;

  const end = Math.min(t, events.length - 1);
  for (let i = 0; i <= end; i++) {
    const e = events[i] as SearchEvent;
    switch (e.type) {
      case "start":
        nodes.set(e.root, {
          id: e.root,
          parent: null,
          call: null,
          depth: 0,
          h: e.status.h,
          done: e.status.done,
          state: e.state ?? null,
          pruned: [],
          bornAt: i,
        });
        focus = e.root;
        break;
      case "expand":
        focus = e.node;
        break;
      case "propose":
        addUsage(usage, e.usage);
        break;
      case "prune": {
        const n = nodes.get(e.node);
        n?.pruned.push({ call: e.call, reason: e.reason, seq: i });
        const label = ruleLabel(e.reason);
        prunedByRule.set(label, (prunedByRule.get(label) ?? 0) + 1);
        lastPrune = { node: e.node, call: e.call, reason: e.reason };
        break;
      }
      case "child":
        forks++;
        forkMsTotal += e.ms;
        nodes.set(e.child, {
          id: e.child,
          parent: e.node,
          call: e.call,
          depth: e.depth,
          h: e.h,
          done: e.done,
          state: e.state ?? null,
          pruned: [],
          bornAt: i,
        });
        if (e.done) doneNode = e.child;
        break;
      case "skill":
        if (e.hit && e.verified) skillHit = true;
        break;
      case "solved":
        solved = true;
        solvedPlan = e.plan;
        break;
      case "stop":
        stop = e.reason;
        break;
      default:
        break;
    }
  }
  const pathEnd = doneNode ?? focus;
  const path: number[] = [];
  for (let id: number | null = pathEnd; id !== null; id = nodes.get(id)?.parent ?? null)
    path.unshift(id);
  return {
    t: end,
    nodes,
    focus: doneNode ?? focus,
    path,
    solved,
    solvedPlan,
    usage,
    forks,
    forkMsTotal,
    prunedByRule,
    lastPrune,
    skillHit,
    stop,
  };
}

/** World to show: the given node's state, or its nearest ancestor that has one stored. */
export function nearestWorld(
  frame: Frame,
  from: number,
): { node: TreeNode; state: WorldSnapshot } | null {
  for (let id: number | null = from; id !== null; id = frame.nodes.get(id)?.parent ?? null) {
    const node = frame.nodes.get(id);
    if (node?.state) return { node, state: node.state };
  }
  return null;
}

export function worldOf(frame: Frame): WorldSnapshot | null {
  return nearestWorld(frame, frame.focus)?.state ?? null;
}

export type TickKind = "model" | "kept" | "pruned" | "memory" | null;

export function tickKind(e: SearchEvent): TickKind {
  if (e.type === "propose" && e.usage.calls > 0) return "model";
  if (e.type === "child") return "kept";
  if (e.type === "prune") return "pruned";
  if (e.type === "skill" && e.hit) return "memory";
  return null;
}

export function parseJsonl<T>(text: string): T[] {
  return text
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as T);
}
