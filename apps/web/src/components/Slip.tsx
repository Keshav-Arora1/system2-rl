/**
 * The rejection slip (DESIGN.md signature move): the move that was cut, the
 * rule as a sentence, the exact row Relate returned, and the Cypher behind it.
 */
import { getDomain } from "@s2rl/domains";
import { formatCall, type ActionCall, type PruneReason, type RuleSpec } from "@s2rl/engine";

function findRule(domainId: string, ruleId: string): RuleSpec | undefined {
  const domain = getDomain(domainId);
  for (const a of domain.actions) {
    const hit = a.pre.find((r) => r.id === ruleId);
    if (hit) return hit;
  }
  return domain.invariants.find((r) => r.id === ruleId);
}

const KIND_TEXT: Record<string, string> = {
  precondition: "Precondition, checked in the parent world before any fork",
  invariant: "Invariant, checked in the fork after the move",
  policy: "Policy rule",
  cycle: "Search rule: back to a state already on this path",
  duplicate: "Search rule: state already reached at least as cheaply",
  "unknown-action": "Not an action in this world",
  "bad-args": "Arguments do not fit the action",
  "engine-error": "The engine could not evaluate the move",
};

export function Slip({
  domain,
  item,
}: {
  domain: string;
  item: { call: ActionCall; reason: PruneReason } | null;
}) {
  if (!item) {
    return (
      <div className="slip empty" aria-live="polite">
        <p>
          No move has been cut yet. When a rule rejects a move, it shows up here with the reason.
        </p>
      </div>
    );
  }
  const { call, reason } = item;
  const ruleId = "ruleId" in reason ? reason.ruleId : null;
  const rule = ruleId ? findRule(domain, ruleId) : undefined;
  const text = "ruleId" in reason ? reason.text : reason.detail;
  const violations = "ruleId" in reason ? reason.violations : [];
  return (
    <div className="slip" aria-live="polite">
      <div className="move">{formatCall(call)}</div>
      <div className="rule">{text}</div>
      {violations.length > 0 ? (
        <div className="why">Relate found: {violations.join("; ")}</div>
      ) : null}
      <div className="meta">
        {KIND_TEXT[reason.kind] ?? reason.kind}
        {ruleId ? (
          <>
            {" "}
            (<code>{ruleId}</code>)
          </>
        ) : null}
        . No model tokens were spent on this decision.
      </div>
      {rule ? (
        <details>
          <summary>The Cypher that made the call</summary>
          <pre>{rule.cypher}</pre>
        </details>
      ) : null}
    </div>
  );
}
