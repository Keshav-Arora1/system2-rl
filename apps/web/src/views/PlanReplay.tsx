/**
 * Replays a model's complete plan through the same Relate rules, in the
 * browser, and stops on the first move a rule rejects.
 */
import {
  formatCall,
  judgePlan,
  type ActionCall,
  type PlanVerdict,
  type Problem,
  type WorldSnapshot,
} from "@s2rl/engine";
import { useEffect, useState } from "react";
import { Slip } from "../components/Slip.tsx";
import { WorldView } from "../components/worlds.tsx";
import { runtimeFor } from "../engine/browser.ts";
import { Check, Cross } from "../components/Icon.tsx";

interface Judged {
  verdict: PlanVerdict;
  states: WorldSnapshot[];
  ms: number;
}

export function PlanReplay({
  problem,
  plan,
  label,
}: {
  problem: Problem;
  plan: ActionCall[];
  label: string;
}) {
  const [judged, setJudged] = useState<Judged | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setJudged(null);
    setError(null);
    setStep(0);
    void (async () => {
      try {
        const runtime = await runtimeFor(problem.domain);
        const t0 = performance.now();
        const verdict = judgePlan(runtime, problem, plan);
        const start = runtime.domain.build(problem.instance);
        const replay = runtime.replay(start, plan, true);
        const ms = performance.now() - t0;
        const states = [
          start,
          ...replay.steps.filter((s) => s.after).map((s) => s.after as WorldSnapshot),
        ];
        if (!cancelled) {
          setJudged({ verdict, states, ms });
          setStep(states.length - 1);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [problem, plan]);

  if (error) return <p className="note">Could not replay this plan: {error}</p>;
  if (!judged) return <p className="note">Loading Relate in your browser and checking the plan…</p>;
  const { verdict, states, ms } = judged;
  const failedStep = verdict.failedAt;
  const failure = failedStep !== null ? verdict.replay.steps[failedStep] : undefined;
  const current = states[Math.min(step, states.length - 1)] ?? null;

  return (
    <div className="watch-grid">
      <section className="panel">
        <header>
          <h2>World</h2>
          <span className="hint">{step === 0 ? "start" : `after move ${step}`}</span>
        </header>
        <div className="body stack-3">
          <WorldView
            domain={problem.domain}
            world={current}
            moved={step > 0 ? (plan[step - 1] ?? null) : null}
          />
          <div className="row">
            <button
              className="btn"
              type="button"
              onClick={() => setStep(Math.max(0, step - 1))}
              disabled={step === 0}
            >
              Previous move
            </button>
            <button
              className="btn"
              type="button"
              onClick={() => setStep(Math.min(states.length - 1, step + 1))}
              disabled={step >= states.length - 1}
            >
              Next move
            </button>
          </div>
        </div>
      </section>
      <section className="panel">
        <header>
          <h2>{label}: the whole plan in one answer</h2>
          <span className="hint">
            {plan.length} moves, checked in {ms.toFixed(1)} ms
          </span>
        </header>
        <div className="body">
          {plan.length === 0 ? (
            <p className="note">The answer contained no readable plan.</p>
          ) : null}
          <ol className="plan-steps">
            {plan.map((c, i) => (
              <li
                key={i}
                className={`${failedStep === i ? "bad" : ""} ${step === i + 1 ? "now" : ""}`}
              >
                {i + 1}. {formatCall(c)}
                {failedStep === i ? (
                  <>
                    {" "}
                    <Cross size={10} />
                  </>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      </section>
      <section className="panel ledger">
        <header>
          <h2>Verdict</h2>
          <span className="hint">
            {verdict.solved ? (
              <span className="tag kept">
                <Check /> solved
              </span>
            ) : (
              <span className="tag pruned">
                <Cross /> not solved
              </span>
            )}
          </span>
        </header>
        <div className="body stack-3">
          <p>
            {verdict.solved
              ? "Every move passed every rule and the goal holds at the end."
              : verdict.failure}
          </p>
          {failure && failure.reason ? (
            <Slip domain={problem.domain} item={{ call: failure.call, reason: failure.reason }} />
          ) : null}
          <p className="note">
            Goal facts holding at the end: {verdict.goalMet} of {verdict.goalTotal}.
          </p>
        </div>
      </section>
    </div>
  );
}
