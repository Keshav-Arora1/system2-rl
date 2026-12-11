import { useEffect, useState } from "react";
import { listRuns } from "./data/api.ts";
import { useRoute } from "./router.ts";
import { Bench } from "./views/Bench.tsx";
import { Lab } from "./views/Lab.tsx";
import { Live } from "./views/Live.tsx";
import { Memory } from "./views/Memory.tsx";
import { Rules } from "./views/Rules.tsx";
import { Watch } from "./views/Watch.tsx";

const NAV: Array<{ id: string; label: string }> = [
  { id: "watch", label: "Watch" },
  { id: "bench", label: "Benchmark" },
  { id: "rules", label: "Rules" },
  { id: "memory", label: "Memory" },
  { id: "lab", label: "Fork lab" },
  { id: "live", label: "Live" },
];

export function App() {
  const route = useRoute();
  const [runs, setRuns] = useState<string[] | null>(null);

  useEffect(() => {
    void listRuns().then(setRuns);
  }, []);

  return (
    <div className="shell">
      <nav className="topbar" aria-label="Main">
        <div className="wordmark">
          SYSTEM2-RL <span>lookahead on Relate</span>
        </div>
        <div className="nav">
          {NAV.map((n) => (
            <a
              key={n.id}
              href={`#/${n.id}`}
              aria-current={route.view === n.id ? "page" : undefined}
            >
              {n.label}
            </a>
          ))}
        </div>
        <div className="engine">Relate 1.4.0 in this tab (WebAssembly)</div>
      </nav>
      <main>
        {runs === null ? (
          <p className="note">Loading…</p>
        ) : route.view === "bench" ? (
          <Bench runs={runs} params={route.params} />
        ) : route.view === "rules" ? (
          <Rules />
        ) : route.view === "memory" ? (
          <Memory runs={runs} />
        ) : route.view === "lab" ? (
          <Lab />
        ) : route.view === "live" ? (
          <Live />
        ) : (
          <Watch runs={runs} params={route.params} />
        )}
      </main>
    </div>
  );
}
