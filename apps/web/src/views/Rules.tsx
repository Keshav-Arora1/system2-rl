import { DOMAINS } from "@s2rl/domains";
import type { DomainSpec, RuleSpec } from "@s2rl/engine";
import { useState } from "react";

function Rule({ rule }: { rule: RuleSpec }) {
  return (
    <li
      className="stack-2"
      style={{ padding: "var(--s2) 0", borderBottom: "1px solid var(--rule-2)" }}
    >
      <div className="row">
        <span
          className={`tag ${rule.kind === "policy" ? "model" : rule.kind === "invariant" ? "memory" : ""}`}
        >
          {rule.kind}
        </span>
        <code>{rule.id}</code>
      </div>
      <p>{rule.text}</p>
      <details>
        <summary className="note">Cypher</summary>
        <pre className="cypher">{rule.cypher}</pre>
      </details>
    </li>
  );
}

export function Rules() {
  const ids = Object.keys(DOMAINS);
  const [id, setId] = useState(ids[0] ?? "blocks");
  const domain = DOMAINS[id] as unknown as DomainSpec<unknown>;
  return (
    <div className="stack-3">
      <div className="lede">
        <h1>The rules, all of them</h1>
        <p>
          Each world is a Relate graph plus these Cypher rules. A rule returns no rows when it
          holds. Each row it returns is one violation, and that row is what the rejection slip
          shows. Models only see the sentences. Nothing here is learned or hidden.
        </p>
      </div>
      <div className="controls">
        <label className="field">
          World
          <select value={id} onChange={(e) => setId(e.target.value)}>
            {ids.map((d) => (
              <option key={d} value={d}>
                {(DOMAINS[d] as unknown as DomainSpec<unknown>).title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <section className="panel">
        <header>
          <h2>{domain.title}</h2>
        </header>
        <div className="body stack-3">
          <p>{domain.summary}</p>
          {domain.actions.map((a) => (
            <div key={a.name} className="stack-2">
              <h3>
                <code>
                  {a.name}({a.params.map((p) => p.name).join(", ")})
                </code>
              </h3>
              <p className="note">{a.summary}</p>
              <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
                {a.pre.map((r) => (
                  <Rule key={r.id} rule={r} />
                ))}
              </ul>
              <details>
                <summary className="note">Effect (Cypher run inside the fork)</summary>
                <pre className="cypher">{a.effect.join(";\n")}</pre>
              </details>
            </div>
          ))}
          <h3>Checked after every move</h3>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {domain.invariants.map((r) => (
              <Rule key={r.id} rule={r} />
            ))}
          </ul>
          <h3>Goal and heuristic</h3>
          <pre className="cypher">{domain.goal.cypher}</pre>
          {domain.heuristic ? <pre className="cypher">{domain.heuristic.cypher}</pre> : null}
        </div>
      </section>
    </div>
  );
}
