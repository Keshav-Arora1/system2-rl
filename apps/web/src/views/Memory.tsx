/**
 * The skill graph, live in this tab: learn a recorded solution, solve the same
 * problem again with zero model calls, then solve a renamed copy the same way.
 * The proposer used for the re-solves throws if it is ever asked, so "0 model
 * calls" is enforced, not just reported.
 */
import { renameBlocks, type BlocksInstance, type HanoiInstance } from "@s2rl/domains";
import {
  formatCall,
  search,
  type Problem,
  type Proposer,
  type SearchResult,
  type WorldSnapshot,
} from "@s2rl/engine";
import { useEffect, useState } from "react";
import { loadProblems, loadRun, type RunRecord } from "../data/api.ts";
import { resetTabMemory, runtimeFor, tabMemory } from "../engine/browser.ts";
import { Check, Cross } from "../components/Icon.tsx";

const neverAsk: Proposer = {
  id: "never",
  async propose() {
    throw new Error(
      "The model was asked for a move. This should not happen when the skill graph knows the answer.",
    );
  },
};

function renamed(problem: Problem): Problem | null {
  if (problem.domain === "blocks") {
    const inst = problem.instance as BlocksInstance;
    const pool = "ZYXWVUTSRQPONMLKJIHGFEDCBA".split("");
    const map = new Map(inst.blocks.map((b, i) => [b, `${pool[i] ?? b}${pool[i] ? "" : "'"}`]));
    return {
      ...problem,
      id: `${problem.id}-renamed`,
      instance: renameBlocks(inst, (b) => map.get(b) ?? b),
    };
  }
  if (problem.domain === "hanoi") {
    const inst = problem.instance as HanoiInstance;
    const map: Record<string, string> = { A: "X", B: "Y", C: "Z" };
    return {
      ...problem,
      id: `${problem.id}-renamed`,
      instance: {
        ...inst,
        pegs: inst.pegs.map((p) => map[p] ?? p),
        from: map[inst.from] ?? inst.from,
        to: map[inst.to] ?? inst.to,
      },
    };
  }
  return null;
}

interface Outcome {
  label: string;
  result: SearchResult;
}

export function Memory({ runs }: { runs: string[] }) {
  const run = runs[runs.length - 1] ?? null;
  const [records, setRecords] = useState<RunRecord[]>([]);
  const [suite, setSuite] = useState<string | null>(null);
  const [pick, setPick] = useState<string>("");
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [stats, setStats] = useState<{ states: number; steps: number; goals: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!run) return;
    loadRun(run).then(({ records: rs, suite: s }) => {
      // Default to the longest solutions found by the 4B model with Relate.
      const rank = (r: RunRecord) =>
        r.setup === "slm-frontier" ? 0 : r.setup.includes("frontier") ? 1 : 2;
      const usable = rs
        .filter(
          (r) => r.solved && r.plan.length > 0 && (r.domain === "blocks" || r.domain === "hanoi"),
        )
        .sort(
          (a, b) =>
            rank(a) - rank(b) ||
            b.planLength - a.planLength ||
            a.problemId.localeCompare(b.problemId),
        );
      setRecords(usable);
      setSuite(s);
      setPick(usable[0] ? `${usable[0].setup}|${usable[0].problemId}` : "");
    });
  }, [run]);

  const refreshStats = async () => setStats((await tabMemory()).stats());

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refreshStats();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const selected = records.find((r) => `${r.setup}|${r.problemId}` === pick) ?? null;

  const problemOf = async (): Promise<Problem> => {
    if (!selected || !suite) throw new Error("Pick a solved problem first.");
    const ps = await loadProblems(suite, selected.domain);
    const p = ps.find((x) => x.id === selected.problemId);
    if (!p) throw new Error(`Problem ${selected.problemId} is not in suite ${suite}.`);
    return p;
  };

  const learn = () =>
    act(async () => {
      const problem = await problemOf();
      const runtime = await runtimeFor(problem.domain);
      const start = runtime.domain.build(problem.instance);
      const replay = runtime.replay(start, selected!.plan, true);
      if (!replay.solved) throw new Error("The recorded plan did not replay; nothing was learned.");
      const states: WorldSnapshot[] = [start, ...replay.steps.map((s) => s.after as WorldSnapshot)];
      (await tabMemory()).recordPath(runtime.domain, states, selected!.plan);
      setOutcomes([]);
    });

  const solve = (which: "same" | "renamed") =>
    act(async () => {
      const original = await problemOf();
      const problem = which === "same" ? original : renamed(original);
      if (!problem) throw new Error("Renaming is available for Blocks World and Tower of Hanoi.");
      const runtime = await runtimeFor(problem.domain);
      const result = await search({
        problem,
        runtime,
        proposer: neverAsk,
        skills: await tabMemory(),
        config: { recordSkills: false },
      });
      setOutcomes((o) => [
        ...o,
        { label: which === "same" ? "Same problem" : "Every object renamed", result },
      ]);
    });

  return (
    <div className="stack-3">
      <div className="lede">
        <h1>The skill graph</h1>
        <p>
          Solved paths are stored in Relate as a graph of verified moves between states. States are
          keyed up to renaming, so a copy of a problem with different names maps onto the same
          states. This page runs in your browser. Nothing here calls a model.
        </p>
      </div>
      {records.length === 0 ? (
        <p className="note">
          This run has no solved Blocks World or Hanoi searches to learn from yet.
        </p>
      ) : (
        <section className="panel">
          <header>
            <h2>Try it</h2>
            <span className="hint">
              {stats
                ? `${stats.states} states, ${stats.steps} verified moves, ${stats.goals} goal ${stats.goals === 1 ? "state" : "states"} in memory`
                : "memory is empty"}
            </span>
          </header>
          <div className="body stack-3">
            <div className="controls">
              <label className="field">
                Solved problem
                <select value={pick} onChange={(e) => setPick(e.target.value)}>
                  {records.map((r) => (
                    <option key={`${r.setup}|${r.problemId}`} value={`${r.setup}|${r.problemId}`}>
                      {r.problemId}: {r.planLength} moves by {r.setupLabel}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn primary"
                type="button"
                onClick={learn}
                disabled={busy}
                aria-busy={busy}
              >
                1. Learn this solution
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => solve("same")}
                disabled={busy || !stats || stats.steps === 0}
              >
                2. Solve it again
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => solve("renamed")}
                disabled={busy || !stats || stats.steps === 0}
              >
                3. Solve a renamed copy
              </button>
              <button
                className="btn"
                type="button"
                onClick={() =>
                  act(async () => {
                    await resetTabMemory();
                    setOutcomes([]);
                  })
                }
                disabled={busy}
              >
                Forget everything
              </button>
            </div>
            {error ? <p style={{ color: "var(--pruned)" }}>{error}</p> : null}
            {outcomes.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Attempt</th>
                    <th>Outcome</th>
                    <th className="n">Model calls</th>
                    <th className="n">Search forks</th>
                    <th className="n">Moves replayed</th>
                    <th className="n">Time</th>
                    <th>First moves</th>
                  </tr>
                </thead>
                <tbody>
                  {outcomes.map((o, i) => (
                    <tr key={i}>
                      <td>{o.label}</td>
                      <td>
                        {o.result.solved ? (
                          <span className="tag memory">
                            <Check /> from memory
                          </span>
                        ) : (
                          <span className="tag pruned">
                            <Cross /> {o.result.stopReason}
                          </span>
                        )}
                      </td>
                      <td className="n">{o.result.usage.calls}</td>
                      <td className="n">{o.result.stats.forks}</td>
                      <td className="n">{o.result.stats.replayedSteps}</td>
                      <td className="n">{o.result.stats.wallMs.toFixed(0)} ms</td>
                      <td className="mono">
                        {o.result.plan
                          .slice(0, 3)
                          .map((c) => formatCall(c))
                          .join(" ")}
                        {o.result.plan.length > 3 ? " …" : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <p className="note">
              A solve from memory replays the stored moves through every rule again before it
              counts. A brand-new problem only reuses states it shares with problems solved before.
            </p>
          </div>
        </section>
      )}
    </div>
  );
}
