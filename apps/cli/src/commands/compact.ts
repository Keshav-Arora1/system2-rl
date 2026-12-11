/**
 * Shrinks traces for publishing. Full traces carry a world snapshot on every
 * event; the published copy keeps snapshots only on the start event and on
 * nodes of the winning line, so the web app can still draw the board where it
 * matters. No-model control traces are dropped from the site (their outcome
 * records stay); the full traces remain in bench/runs.
 */
import type { SearchEvent } from "@s2rl/engine";

export function compactTrace(events: SearchEvent[]): SearchEvent[] {
  const parent = new Map<number, number>();
  let leaf: number | null = null;
  for (const e of events) {
    if (e.type === "child") {
      parent.set(e.child, e.node);
      if (e.done) leaf = e.child;
    }
  }
  const keep = new Set<number>([0]);
  for (let n: number | undefined = leaf ?? undefined; n !== undefined; n = parent.get(n))
    keep.add(n);
  return events.map((e) => {
    if (e.type === "child" && e.state && !keep.has(e.child)) {
      const { state: _state, ...rest } = e;
      return rest as SearchEvent;
    }
    return e;
  });
}
