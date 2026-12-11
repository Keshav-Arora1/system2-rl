/**
 * One time axis for the whole search. Space plays or pauses, arrow keys
 * step, Home and End jump. Ticks: blue = model call, green = kept move,
 * red = cut move, amber = answered from the skill graph.
 */
import type { SearchEvent } from "@s2rl/engine";
import { useEffect, useRef } from "react";
import { tickKind } from "../data/trace.ts";

interface Props {
  events: SearchEvent[];
  t: number;
  onChange: (t: number) => void;
  playing: boolean;
  onPlaying: (p: boolean) => void;
  speed: number;
  onSpeed: (s: number) => void;
}

export function Timeline({ events, t, onChange, playing, onPlaying, speed, onSpeed }: Props) {
  const last = Math.max(0, events.length - 1);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!playing) return;
    if (t >= last) {
      onPlaying(false);
      return;
    }
    const id = window.setTimeout(() => onChange(Math.min(last, t + 1)), 220 / speed);
    return () => window.clearTimeout(id);
  }, [playing, t, last, speed, onChange, onPlaying]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === " ") {
      e.preventDefault();
      onPlaying(!playing);
    } else if (e.key === "ArrowRight") onChange(Math.min(last, t + 1));
    else if (e.key === "ArrowLeft") onChange(Math.max(0, t - 1));
    else if (e.key === "Home") onChange(0);
    else if (e.key === "End") onChange(last);
    else return;
    e.preventDefault();
  };

  const seek = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const ratio = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    onChange(Math.round(ratio * last));
  };

  return (
    <div className="timeline panel" onKeyDown={onKey}>
      <button
        className="btn primary"
        type="button"
        onClick={() => onPlaying(!playing)}
        aria-pressed={playing}
        disabled={events.length === 0}
      >
        {playing ? "Pause" : t >= last && last > 0 ? "Replay" : "Play"}
      </button>
      <select
        aria-label="Playback speed"
        value={speed}
        onChange={(e) => onSpeed(Number(e.target.value))}
      >
        <option value={1}>1x</option>
        <option value={4}>4x</option>
        <option value={16}>16x</option>
      </select>
      <div
        ref={ref}
        className="ticks"
        role="slider"
        tabIndex={0}
        aria-label="Search timeline"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={t}
        aria-valuetext={`event ${t + 1} of ${events.length}`}
        onClick={(e) => seek(e.clientX)}
      >
        {events.map((e, i) => {
          const kind = tickKind(e);
          if (!kind) return null;
          return (
            <span
              key={i}
              className={`tick ${kind}`}
              style={{ left: `${(i / Math.max(1, last)) * 100}%` }}
            />
          );
        })}
        <span className="head" style={{ left: `${(t / Math.max(1, last)) * 100}%` }} />
      </div>
      <span className="pos">
        event {Math.min(t + 1, events.length)} of {events.length}
      </span>
    </div>
  );
}
