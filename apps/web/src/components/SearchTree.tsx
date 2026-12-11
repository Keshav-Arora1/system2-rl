/**
 * The search as chess-engine "lines": root on the left, each kept move a box,
 * the chosen path in bold, and a red count of moves cut at each node.
 *
 * Large trees default to the "main line" view: the current best path plus the
 * alternatives considered at each step. The view keeps the focused node
 * scrolled into sight, so a 100-node search never opens on an empty corner.
 */
import { formatCall } from "@s2rl/engine";
import { hierarchy, tree } from "d3-hierarchy";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Frame, TreeNode } from "../data/trace.ts";
import { CrossMark } from "./Icon.tsx";

interface Props {
  frame: Frame;
  selected: number | null;
  onSelect: (id: number) => void;
}

interface Datum {
  node: TreeNode;
  children: Datum[];
}

const ROW = 26;
const COL = 168;
const BOX_W = 150;
const BOX_H = 20;
const LINES_THRESHOLD = 40;

/** Nodes on the path, plus the alternatives tried at each step of it. */
export function mainLineIds(frame: Frame): Set<number> {
  const keep = new Set(frame.path);
  for (const n of frame.nodes.values()) {
    if (n.parent !== null && keep.has(n.parent) && frame.path.includes(n.parent)) keep.add(n.id);
  }
  return keep;
}

export function SearchTree({ frame, selected, onSelect }: Props) {
  const [view, setView] = useState<"lines" | "full" | null>(null);
  const effective = view ?? (frame.nodes.size > LINES_THRESHOLD ? "lines" : "full");
  const box = useRef<HTMLDivElement>(null);

  const layout = useMemo(() => {
    const visible = effective === "lines" ? mainLineIds(frame) : null;
    const byParent = new Map<number | null, TreeNode[]>();
    for (const n of frame.nodes.values()) {
      if (visible && !visible.has(n.id)) continue;
      const list = byParent.get(n.parent) ?? [];
      list.push(n);
      byParent.set(n.parent, list);
    }
    const build = (n: TreeNode): Datum => ({
      node: n,
      children: (byParent.get(n.id) ?? []).sort((a, b) => a.id - b.id).map(build),
    });
    const rootNode = (byParent.get(null) ?? [])[0];
    if (!rootNode) return null;
    const root = hierarchy<Datum>(build(rootNode), (d) => d.children);
    tree<Datum>().nodeSize([ROW, COL])(root);
    const descendants = root.descendants();
    const minX = Math.min(...descendants.map((d) => d.x ?? 0));
    const maxX = Math.max(...descendants.map((d) => d.x ?? 0));
    const maxY = Math.max(...descendants.map((d) => d.y ?? 0));
    return {
      root,
      descendants,
      links: root.links(),
      offset: -minX + ROW,
      height: maxX - minX + ROW * 2,
      width: maxY + COL + 40,
    };
  }, [frame, effective]);

  const target = selected ?? frame.focus;
  // Keep the focused node in view as the search grows.
  useEffect(() => {
    const el = box.current;
    if (!el || !layout) return;
    const d = layout.descendants.find((x) => x.data.node.id === target);
    if (!d) return;
    const x = (d.y ?? 0) + 8;
    const y = (d.x ?? 0) + layout.offset;
    const left = Math.max(0, x - el.clientWidth * 0.55);
    const top = Math.max(0, y - el.clientHeight / 2);
    if (typeof el.scrollTo === "function") el.scrollTo({ left, top });
  }, [layout, target]);

  if (!layout) return <p className="note">The search has not started.</p>;
  const onPath = new Set(frame.path);
  const pos = (d: { x?: number; y?: number }) => ({
    x: (d.y ?? 0) + 8,
    y: (d.x ?? 0) + layout.offset,
  });
  const hiddenCount = frame.nodes.size - layout.descendants.length;

  return (
    <div className="stack-2">
      <div className="row note" style={{ gap: "var(--s2)" }}>
        <span>
          {frame.nodes.size} states kept
          {hiddenCount > 0
            ? `; showing the main line and its alternatives (${hiddenCount} more hidden)`
            : ""}
          .
        </span>
        {frame.nodes.size > 8 ? (
          <button
            className="btn"
            type="button"
            onClick={() => setView(effective === "lines" ? "full" : "lines")}
          >
            {effective === "lines" ? "Show the whole tree" : "Show the main line"}
          </button>
        ) : null}
      </div>
      <div className="tree" role="tree" aria-label="Search tree" ref={box}>
        <svg width={layout.width} height={layout.height}>
          {layout.links.map((l) => {
            const s = pos(l.source);
            const t = pos(l.target);
            const path = onPath.has(l.target.data.node.id) && onPath.has(l.source.data.node.id);
            return (
              <path
                key={`${l.source.data.node.id}-${l.target.data.node.id}`}
                className={`link${path ? " path" : ""}`}
                d={`M${s.x + BOX_W},${s.y} C${s.x + BOX_W + 10},${s.y} ${t.x - 10},${t.y} ${t.x},${t.y}`}
              />
            );
          })}
          {layout.descendants.map((d) => {
            const n = d.data.node;
            const p = pos(d);
            const classes = ["node", "kept"];
            if (onPath.has(n.id)) classes.push("path");
            if (n.done) classes.push("done");
            if (n.id === selected) classes.push("focus");
            const label = n.call ? formatCall(n.call) : "start";
            const cut = n.pruned.length;
            return (
              <g
                key={n.id}
                className={`${classes.join(" ")} enter`}
                transform={`translate(${p.x}, ${p.y - BOX_H / 2})`}
                role="treeitem"
                aria-selected={n.id === selected}
                tabIndex={0}
                onClick={() => onSelect(n.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") onSelect(n.id);
                }}
              >
                <title>{`${label}: ${n.done ? "goal reached" : `about ${n.h} moves left`}${cut ? `, ${cut} moves cut here` : ""}`}</title>
                <rect width={BOX_W} height={BOX_H} rx={2} />
                <text x={6} y={14} fill="var(--ink)">
                  {label.length > 17 ? `${label.slice(0, 16)}…` : label}
                </text>
                <text x={BOX_W - 6} y={14} textAnchor="end" fill="var(--ink-2)">
                  {n.done ? "goal" : `h${n.h}`}
                </text>
                {cut > 0 ? (
                  <g>
                    <CrossMark x={BOX_W + 4} y={6} />
                    <text className="cut" x={BOX_W + 15} y={14}>
                      {cut}
                    </text>
                  </g>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
