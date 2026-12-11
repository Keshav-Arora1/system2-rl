/**
 * Board + lines + ledger + timeline for one search trace. Used for recorded
 * traces and for live searches (events arrive while it renders).
 */
import {
  describeReason,
  formatCall,
  type ActionCall,
  type PruneReason,
  type SearchEvent,
} from "@s2rl/engine";
import { useEffect, useMemo, useState } from "react";
import { Ledger } from "../components/Ledger.tsx";
import { SearchTree } from "../components/SearchTree.tsx";
import { Slip } from "../components/Slip.tsx";
import { Timeline } from "../components/Timeline.tsx";
import { WorldView } from "../components/worlds.tsx";
import { frameAt, nearestWorld } from "../data/trace.ts";
import { Check, Cross } from "../components/Icon.tsx";

export function SearchView({
  domain,
  events,
  follow = false,
}: {
  domain: string;
  events: SearchEvent[];
  follow?: boolean;
}) {
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const [selected, setSelected] = useState<number | null>(null);
  const [slipItem, setSlipItem] = useState<{ call: ActionCall; reason: PruneReason } | null>(null);

  // Live mode keeps the head at the newest event.
  useEffect(() => {
    if (follow) setT(Math.max(0, events.length - 1));
  }, [follow, events.length]);

  // A new trace starts paused at the first event.
  useEffect(() => {
    if (!follow) {
      setT(0);
      setSelected(null);
      setSlipItem(null);
    }
  }, [events, follow]);

  const frame = useMemo(() => frameAt(events, t), [events, t]);
  const selectedNode = selected !== null ? frame.nodes.get(selected) : undefined;
  const wanted = selectedNode ?? frame.nodes.get(frame.focus);
  const drawn = wanted ? nearestWorld(frame, wanted.id) : null;
  const world = drawn?.state ?? null;
  // Published traces store worlds only on the winning line; say when an earlier world is drawn.
  const shownNode = drawn?.node ?? wanted;
  const approximate = Boolean(wanted && drawn && drawn.node.id !== wanted.id);
  const slip = slipItem ?? frame.lastPrune;

  return (
    <div className="stack-3">
      <div className="watch-grid">
        <section className="panel" aria-labelledby="board-h">
          <header>
            <h2 id="board-h">World</h2>
            <span className="hint">
              {shownNode ? (shownNode.call ? `after ${formatCall(shownNode.call)}` : "start") : ""}
              {shownNode
                ? `, ${shownNode.done ? "goal reached" : `${shownNode.h} estimated moves left`}`
                : ""}
              {approximate ? " (nearest stored step)" : ""}
            </span>
          </header>
          <div className="body">
            <WorldView domain={domain} world={world} moved={shownNode?.call ?? null} />
          </div>
        </section>

        <section className="panel" aria-labelledby="lines-h">
          <header>
            <h2 id="lines-h">Search lines</h2>
            <span className="hint">
              bold: current best path; red number: moves cut at that node
            </span>
          </header>
          <div className="body">
            <SearchTree
              frame={frame}
              selected={selected}
              onSelect={(id) => setSelected(id === selected ? null : id)}
            />
            {selectedNode && selectedNode.pruned.length > 0 ? (
              <div className="stack-2" style={{ marginTop: "var(--s3)" }}>
                <h3>Cut at this node</h3>
                <ul className="plan-steps" style={{ columns: 1 }}>
                  {selectedNode.pruned.map((p) => (
                    <li key={p.seq}>
                      <button
                        className="btn"
                        type="button"
                        onClick={() => setSlipItem({ call: p.call, reason: p.reason })}
                      >
                        <span style={{ color: "var(--pruned)", display: "inline-flex" }}>
                          <Cross />
                        </span>{" "}
                        {formatCall(p.call)}
                      </button>{" "}
                      <span className="note">{describeReason(p.reason)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>

        <section className="panel ledger" aria-labelledby="ledger-h">
          <header>
            <h2 id="ledger-h">Ledger</h2>
            <span className="hint">
              {frame.solved ? (
                <span className="tag kept">
                  <Check /> solved
                </span>
              ) : frame.stop ? (
                <span className="tag pruned">stopped: {frame.stop}</span>
              ) : (
                "running"
              )}
            </span>
          </header>
          <div className="body stack-3">
            <Ledger frame={frame} />
            <h3>Latest rejection</h3>
            <Slip domain={domain} item={slip} />
          </div>
        </section>
      </div>
      <Timeline
        events={events}
        t={t}
        onChange={setT}
        playing={playing}
        onPlaying={setPlaying}
        speed={speed}
        onSpeed={setSpeed}
      />
      {frame.solvedPlan ? (
        <section className="panel">
          <header>
            <h2>Plan found</h2>
            <span className="hint">
              {frame.solvedPlan.length} moves, every one checked by Relate
            </span>
          </header>
          <div className="body">
            <ol className="plan-steps">
              {frame.solvedPlan.map((c, i) => (
                <li key={i}>
                  {i + 1}. {formatCall(c)}
                </li>
              ))}
            </ol>
          </div>
        </section>
      ) : null}
    </div>
  );
}
