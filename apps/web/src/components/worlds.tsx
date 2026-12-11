/**
 * Domain-specific drawings of a world. A generic node-link "hairball" says
 * nothing; each domain gets the picture its users would draw on paper.
 */
import { misplacedBlocks, stacksOf } from "@s2rl/domains";
import type { ActionCall, WorldSnapshot } from "@s2rl/engine";
import { Check, Cross } from "./Icon.tsx";

const CELL = 30;

function wellPlacedSet(world: WorldSnapshot): Set<string> {
  const on = new Map<string, string>();
  const goal = new Map<string, string>();
  for (const r of world.rels) {
    if (r.type === "ON") on.set(r.from, r.to);
    if (r.type === "GOAL_ON") goal.set(r.from, r.to);
  }
  const ok = new Set<string>();
  const check = (b: string, d: number): boolean => {
    const s = on.get(b);
    if (!s || s !== goal.get(b)) return false;
    if (!on.has(s) || d > 40) return true;
    return check(s, d + 1);
  };
  for (const b of on.keys()) if (check(b, 0)) ok.add(b);
  return ok;
}

export function BlocksView({ world, moved }: { world: WorldSnapshot; moved?: ActionCall | null }) {
  const stacks = stacksOf(world, "ON");
  const goals = stacksOf(world, "GOAL_ON");
  const placed = wellPlacedSet(world);
  const tallest = Math.max(1, ...stacks.map((s) => s.length), ...goals.map((s) => s.length));
  const gap = 10;
  const width = stacks.length * (CELL + gap) + gap;
  const goalScale = 0.55;
  const goalWidth = goals.length * (CELL * goalScale + 6) + 6;
  const height = tallest * CELL + 34;
  const movedBlock = moved ? String(moved.args["block"] ?? "") : "";
  return (
    <figure className="stack-2" style={{ margin: 0 }} aria-label="Blocks World state">
      <svg viewBox={`0 0 ${width + goalWidth + 40} ${height}`} width="100%" role="img">
        <title>Stacks now, and goal stacks on the right</title>
        {stacks.map((stack, i) =>
          stack.map((b, j) => {
            const x = gap + i * (CELL + gap);
            const y = height - 22 - (j + 1) * CELL;
            const isPlaced = placed.has(b);
            return (
              <g key={b}>
                <rect
                  x={x}
                  y={y}
                  width={CELL}
                  height={CELL - 2}
                  fill={isPlaced ? "var(--kept-bg)" : "var(--sheet)"}
                  stroke={
                    b === movedBlock ? "var(--model)" : isPlaced ? "var(--kept)" : "var(--ink)"
                  }
                  strokeWidth={b === movedBlock ? 2.5 : 1.25}
                />
                <text
                  x={x + CELL / 2}
                  y={y + CELL / 2 + 4}
                  textAnchor="middle"
                  fontFamily="var(--mono)"
                  fontSize="13"
                  fill="var(--ink)"
                >
                  {b}
                </text>
              </g>
            );
          }),
        )}
        <line
          x1={0}
          x2={width}
          y1={height - 21}
          y2={height - 21}
          stroke="var(--ink)"
          strokeWidth="2"
        />
        <text x={4} y={height - 5} fontSize="11" fill="var(--ink-2)">
          table
        </text>
        <g transform={`translate(${width + 30}, 0)`}>
          {goals.map((stack, i) =>
            stack.map((b, j) => {
              const s = CELL * goalScale;
              const x = 6 + i * (s + 6);
              const y = height - 22 - (j + 1) * s;
              return (
                <g key={`g-${b}`}>
                  <rect
                    x={x}
                    y={y}
                    width={s}
                    height={s - 1}
                    fill="none"
                    stroke="var(--ink-3)"
                    strokeDasharray="2 2"
                  />
                  <text
                    x={x + s / 2}
                    y={y + s / 2 + 3}
                    textAnchor="middle"
                    fontFamily="var(--mono)"
                    fontSize="9"
                    fill="var(--ink-2)"
                  >
                    {b}
                  </text>
                </g>
              );
            }),
          )}
          <line x1={0} x2={goalWidth} y1={height - 21} y2={height - 21} stroke="var(--ink-3)" />
          <text x={4} y={height - 5} fontSize="11" fill="var(--ink-2)">
            goal
          </text>
        </g>
      </svg>
      <figcaption className="note">
        Green blocks are already in their final place. {misplacedBlocks(world)} still need to move.
        Dashed: the goal.
      </figcaption>
    </figure>
  );
}

export function HanoiView({ world, moved }: { world: WorldSnapshot; moved?: ActionCall | null }) {
  const pegs = world.nodes
    .filter((n) => n.labels.includes("Peg"))
    .map((n) => n.key)
    .sort();
  const sizes = new Map(
    world.nodes
      .filter((n) => n.labels.includes("Disk"))
      .map((n) => [n.key, Number(n.props["size"])]),
  );
  const max = Math.max(1, ...sizes.values());
  const above = new Map<string, string>();
  for (const r of world.rels) if (r.type === "ON") above.set(r.to, r.from);
  const target = world.rels.find((r) => r.type === "GOAL_ON" && sizes.get(r.from) === max)?.to;
  const W = 120;
  const H = (max + 2) * 16 + 24;
  return (
    <figure style={{ margin: 0 }} aria-label="Tower of Hanoi state">
      <svg viewBox={`0 0 ${pegs.length * W} ${H}`} width="100%" role="img">
        <title>Pegs and disks</title>
        {pegs.map((p, i) => {
          const disks: string[] = [];
          for (let cur = above.get(p); cur !== undefined && disks.length < 32; cur = above.get(cur))
            disks.push(cur);
          const cx = i * W + W / 2;
          return (
            <g key={p}>
              <line x1={cx} x2={cx} y1={18} y2={H - 20} stroke="var(--ink-3)" strokeWidth="3" />
              <line
                x1={cx - W / 2 + 8}
                x2={cx + W / 2 - 8}
                y1={H - 20}
                y2={H - 20}
                stroke="var(--ink)"
                strokeWidth="2"
              />
              {disks.map((d, j) => {
                const w = 18 + ((sizes.get(d) ?? 1) / max) * (W - 34);
                const y = H - 20 - (j + 1) * 16;
                const isMoved = moved && j === disks.length - 1 && moved.args["to"] === p;
                return (
                  <rect
                    key={d}
                    x={cx - w / 2}
                    y={y}
                    width={w}
                    height={14}
                    rx={2}
                    fill="var(--sheet)"
                    stroke={isMoved ? "var(--model)" : "var(--ink)"}
                    strokeWidth={isMoved ? 2.5 : 1.25}
                  />
                );
              })}
              <text
                x={cx}
                y={H - 4}
                textAnchor="middle"
                fontFamily="var(--mono)"
                fontSize="12"
                fill={p === target ? "var(--kept)" : "var(--ink-2)"}
              >
                {p}
                {p === target ? " (target)" : ""}
              </text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export function MigrateView({ world, moved }: { world: WorldSnapshot; moved?: ActionCall | null }) {
  const versions = new Map(
    world.nodes.filter((n) => n.labels.includes("Version")).map((n) => [n.key, n.props]),
  );
  const services = world.nodes
    .filter((n) => n.labels.includes("Service"))
    .map((n) => n.key)
    .sort();
  const runs = new Map(world.rels.filter((r) => r.type === "RUNS").map((r) => [r.from, r.to]));
  const targets = new Map(world.rels.filter((r) => r.type === "TARGET").map((r) => [r.from, r.to]));
  const has = (s: string) =>
    world.rels
      .filter((r) => r.type === "HAS" && r.from === s)
      .map((r) => r.to)
      .sort();
  return (
    <table className="data" aria-label="Service versions">
      <thead>
        <tr>
          <th>Service</th>
          <th>Versions (running is filled, target is outlined)</th>
        </tr>
      </thead>
      <tbody>
        {services.map((s) => (
          <tr key={s}>
            <td className="mono">{s}</td>
            <td>
              <div className="row" style={{ gap: 6 }}>
                {has(s).map((v) => {
                  const running = runs.get(s) === v;
                  const target = targets.get(s) === v;
                  const cve = versions.get(v)?.["cve"] === true;
                  const isMoved = moved?.args["version"] === v;
                  return (
                    <span
                      key={v}
                      className="mono"
                      title={cve ? "open CVE: policy forbids deploying it" : undefined}
                      style={{
                        padding: "1px 6px",
                        border: `${target ? 2 : 1}px ${target ? "solid" : "solid"} ${isMoved ? "var(--model)" : target ? "var(--kept)" : "var(--rule)"}`,
                        background: running ? "var(--ink)" : "var(--sheet)",
                        color: running ? "var(--paper)" : cve ? "var(--pruned)" : "var(--ink)",
                        textDecoration: cve ? "line-through" : "none",
                      }}
                    >
                      @{String(versions.get(v)?.["n"])}
                      {cve ? (
                        <>
                          {" "}
                          <Cross size={9} />
                        </>
                      ) : null}
                    </span>
                  );
                })}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DeskView({ world }: { world: WorldSnapshot }) {
  const props = new Map(world.nodes.map((n) => [n.key, n.props]));
  const rel = (type: string, from?: string, to?: string) =>
    world.rels.some(
      (r) =>
        r.type === type &&
        (from === undefined || r.from === from) &&
        (to === undefined || r.to === to),
    );
  const tickets = world.rels
    .filter((r) => r.type === "ABOUT")
    .sort((a, b) => a.from.localeCompare(b.from));
  const mark = (ok: boolean, label: string) => (
    <span className={`tag ${ok ? "kept" : ""}`}>
      {ok ? <Check /> : null}
      {label}
    </span>
  );
  return (
    <table className="data" aria-label="Tickets">
      <thead>
        <tr>
          <th>Ticket</th>
          <th>Order</th>
          <th>Progress</th>
        </tr>
      </thead>
      <tbody>
        {tickets.map((t) => {
          const order = t.to;
          const customer = world.rels.find((r) => r.type === "FROM" && r.from === t.from)?.to ?? "";
          const o = props.get(order) ?? {};
          const c = props.get(customer) ?? {};
          return (
            <tr key={t.from}>
              <td className="mono">
                {t.from}
                <div className="note">
                  {customer} {String(c["name"] ?? "")}
                </div>
              </td>
              <td className="mono">
                {order} ${String(o["amount"])}
                <div className="note">{String(o["status"])}</div>
              </td>
              <td>
                <div className="row" style={{ gap: 4 }}>
                  {mark(c["verified"] === true, "identity")}
                  {mark(o["looked_up"] === true, "looked up")}
                  {Number(o["amount"]) > 200
                    ? mark(rel("APPROVED", undefined, order), "approved")
                    : null}
                  {mark(rel("REFUNDED_TO", order), "refunded")}
                  {mark(rel("EMAILED", customer, "refund_confirmation"), "told")}
                  {mark(props.get(t.from)?.["status"] === "closed", "closed")}
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function WorldView({
  domain,
  world,
  moved,
}: {
  domain: string;
  world: WorldSnapshot | null;
  moved?: ActionCall | null;
}) {
  if (!world) return <p className="note">No world to show yet.</p>;
  switch (domain) {
    case "blocks":
      return <BlocksView world={world} moved={moved ?? null} />;
    case "hanoi":
      return <HanoiView world={world} moved={moved ?? null} />;
    case "migrate":
      return <MigrateView world={world} moved={moved ?? null} />;
    case "desk":
      return <DeskView world={world} />;
    default:
      return <pre className="cypher">{JSON.stringify(world, null, 1).slice(0, 2000)}</pre>;
  }
}
