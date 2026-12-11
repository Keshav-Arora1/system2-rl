import type { Frame } from "../data/trace.ts";

const usd = (x: number) => (x < 0.01 ? `$${x.toFixed(5)}` : `$${x.toFixed(4)}`);

export function Ledger({ frame }: { frame: Frame }) {
  const pruned = [...frame.prunedByRule.entries()].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...pruned.map(([, n]) => n));
  const totalCut = pruned.reduce((a, [, n]) => a + n, 0);
  return (
    <div className="stack-3">
      <dl>
        <dt>Model calls</dt>
        <dd>{frame.usage.calls}</dd>
        <dt>Tokens in / out</dt>
        <dd>
          {frame.usage.inputTokens} / {frame.usage.outputTokens}
        </dd>
        <dt>Cost at list price</dt>
        <dd>
          {frame.usage.costUsd > 0
            ? usd(frame.usage.costUsd)
            : frame.usage.calls > 0
              ? "no published price"
              : "$0"}
        </dd>
        <dt>Moves tried in forks</dt>
        <dd>{frame.forks}</dd>
        <dt>Mean fork time</dt>
        <dd>{frame.forks ? `${(frame.forkMsTotal / frame.forks).toFixed(2)} ms` : "n/a"}</dd>
        <dt>Moves cut by rules</dt>
        <dd>{totalCut}</dd>
        <dt>From the skill graph</dt>
        <dd>{frame.skillHit ? "yes" : "no"}</dd>
      </dl>
      {pruned.length > 0 ? (
        <div className="bars" aria-label="Moves cut, by rule">
          {pruned.map(([rule, n]) => (
            <div className="bar" key={rule}>
              <div className="track">
                <div className="fill" style={{ width: `${(n / max) * 100}%` }} />
                <div className="label">{rule}</div>
              </div>
              <div className="count">{n}</div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
