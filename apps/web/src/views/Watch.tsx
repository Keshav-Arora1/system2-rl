import type { Problem, SearchEvent } from "@s2rl/engine";
import { useEffect, useMemo, useState } from "react";
import { loadProblems, loadRun, loadTrace, type Report, type RunRecord } from "../data/api.ts";
import { navigate } from "../router.ts";
import { PlanReplay } from "./PlanReplay.tsx";
import { SearchView } from "./SearchView.tsx";
import { Check, Cross } from "../components/Icon.tsx";

const usd = (x: number) => (x < 0.01 ? `$${x.toFixed(5)}` : `$${x.toFixed(4)}`);

interface Props {
  runs: string[];
  params: URLSearchParams;
}

export function Watch({ runs, params }: Props) {
  const run = params.get("run") ?? runs[runs.length - 1] ?? null;
  const [data, setData] = useState<{ suite: string; records: RunRecord[]; report: Report } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!run) return;
    setData(null);
    setError(null);
    loadRun(run).then(setData, (e: unknown) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
  }, [run]);

  const problems = useMemo(
    () => [...new Set((data?.records ?? []).map((r) => r.problemId))].sort(),
    [data],
  );
  const problemId =
    params.get("problem") ?? pickInteresting(data?.records ?? []) ?? problems[0] ?? null;
  const forProblem = (data?.records ?? []).filter((r) => r.problemId === problemId);
  const setupId =
    params.get("setup") ?? forProblem.find((r) => r.trace)?.setup ?? forProblem[0]?.setup ?? null;
  const record = forProblem.find((r) => r.setup === setupId) ?? null;

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) next.set(k, v);
    navigate(`watch?${next.toString()}`);
  };

  if (!run) {
    return (
      <section className="panel">
        <div className="body stack-2">
          <h2>No runs published yet</h2>
          <p>
            Run a benchmark, then publish it into the web app:{" "}
            <code>pnpm s2rl bench run --suite v1 --run demo</code> and{" "}
            <code>pnpm s2rl bench publish --run demo</code>.
          </p>
        </div>
      </section>
    );
  }
  if (error)
    return (
      <p className="note">
        Could not load run {run}: {error}
      </p>
    );
  if (!data) return <p className="note">Loading run {run}…</p>;

  return (
    <div className="stack-3">
      <div className="lede">
        <h1>Watch a search, move by move</h1>
        <p>
          A model suggests moves. Relate tries each one in a throwaway copy of the world and checks
          it against the rules. Red marks a move a rule cut; green marks a move that was kept. Every
          trace here was recorded from real API calls and replays without any.
        </p>
      </div>
      <div className="controls">
        <label className="field">
          Run
          <select
            value={run}
            onChange={(e) => navigate(`watch?run=${encodeURIComponent(e.target.value)}`)}
          >
            {runs.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Problem
          <select
            value={problemId ?? ""}
            onChange={(e) => set({ problem: e.target.value, setup: "" })}
          >
            {problems.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
      </div>
      <ProblemOutcomes records={forProblem} current={setupId} onPick={(s) => set({ setup: s })} />
      {record ? (
        <RecordView run={run} suite={data.suite} record={record} />
      ) : (
        <p className="note">No result for this problem yet.</p>
      )}
    </div>
  );
}

/** Default to a task where the model + Relate won and the same model alone lost. */
function pickInteresting(records: RunRecord[]): string | null {
  for (const [ours, alone] of [
    ["slm-frontier", "slm-solo"],
    ["small-search", "big-solo"],
  ] as const) {
    const won = new Set(
      records.filter((r) => r.setup === ours && r.solved).map((r) => r.problemId),
    );
    const preferred = records.find(
      (r) =>
        r.setup === alone && !r.solved && won.has(r.problemId) && r.problemId === "blocks-L6-03",
    );
    const lost =
      preferred ?? records.find((r) => r.setup === alone && !r.solved && won.has(r.problemId));
    if (lost) return lost.problemId;
  }
  return records.find((r) => r.solved)?.problemId ?? null;
}

const SETUP_ORDER = [
  "slm-frontier",
  "slm-solo",
  "slm-solo-fast",
  "moe-frontier",
  "moe-solo",
  "ctrl-heuristic",
  "ctrl-goal",
  "ctrl-random",
  "heuristic",
  "random-legal",
];

function ProblemOutcomes({
  records: unordered,
  current,
  onPick,
}: {
  records: RunRecord[];
  current: string | null;
  onPick: (setup: string) => void;
}) {
  const rank = (s: string) => {
    const i = SETUP_ORDER.indexOf(s);
    return i < 0 ? 100 : i;
  };
  const records = [...unordered].sort((a, b) => rank(a.setup) - rank(b.setup));
  const priced = records.some((r) => r.usage.costUsd > 0);
  return (
    <section className="panel">
      <header>
        <h2>Same problem, every setup</h2>
        <span className="hint">select a row to watch it</span>
      </header>
      <div className="body">
        <table className="data">
          <thead>
            <tr>
              <th>Setup</th>
              <th>Outcome</th>
              <th className="n">Moves</th>
              <th className="n">Model calls</th>
              <th className="n">Tokens</th>
              {priced ? <th className="n">List price</th> : null}
            </tr>
          </thead>
          <tbody>
            {records.map((r) => (
              <tr
                key={r.setup}
                data-click
                tabIndex={0}
                aria-selected={r.setup === current}
                className={r.setup === current ? "ours" : ""}
                onClick={() => onPick(r.setup)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onPick(r.setup);
                }}
              >
                <td>{r.setupLabel}</td>
                <td>
                  {r.solved ? (
                    <span className="tag kept">
                      <Check /> solved{r.source === "skill" ? " from memory" : ""}
                    </span>
                  ) : (
                    <span className="tag pruned">
                      <Cross /> {shortFailure(r)}
                    </span>
                  )}
                </td>
                <td className="n">{r.solved ? r.planLength : "–"}</td>
                <td className="n">{r.usage.calls}</td>
                <td className="n">{r.usage.inputTokens + r.usage.outputTokens}</td>
                {priced ? <td className="n">{usd(r.usage.costUsd)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function shortFailure(r: RunRecord): string {
  if (r.failureRule === "goal-not-reached") return "goal not reached";
  if (r.failureRule && r.failureRule !== "unreadable") return `broke ${r.failureRule}`;
  if (r.stopReason === "max-expansions") return "ran out of model calls";
  return r.stopReason.replace("-", " ");
}

function RecordView({ run, suite, record }: { run: string; suite: string; record: RunRecord }) {
  const [problem, setProblem] = useState<Problem | null>(null);
  const [events, setEvents] = useState<SearchEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setProblem(null);
    setEvents(null);
    setError(null);
    loadProblems(suite, record.domain).then(
      (ps) => setProblem(ps.find((p) => p.id === record.problemId) ?? null),
      (e: unknown) => setError(String(e)),
    );
    if (record.trace)
      loadTrace(run, record.trace).then(setEvents, (e: unknown) => setError(String(e)));
  }, [run, suite, record]);

  if (error) return <p className="note">{error}</p>;
  if (!problem) return <p className="note">Loading the problem…</p>;
  if (record.trace)
    return events ? (
      <SearchView domain={record.domain} events={events} />
    ) : (
      <p className="note">Loading the trace…</p>
    );
  return <PlanReplay problem={problem} plan={record.plan} label={record.setupLabel} />;
}
