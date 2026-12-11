/**
 * The demo video's soundtrack, built from the cues the recorder logged.
 *
 * - Mouse clicks where the cursor clicks, key taps where a key is pressed.
 * - A soft swish on page changes and scrolls, a pop when something is outlined.
 * - A low two-note tone when a plan breaks a rule; a chime when a plan is found.
 * - The search itself, sonified from its trace: each kept move ticks on a
 *   pentatonic scale that rises as the estimated moves left fall, each cut
 *   move knocks low, each model call blips.
 * - A quiet open-fifth bed under everything (S2RL_DEMO_BED=0 drops it).
 *
 * Each sound is set to a loudness (LEVELS), not a gain. S2RL_DEMO_GAIN=<dB>
 * moves the whole mix up or down; a limiter keeps peaks under -2.5 dBFS.
 *
 *   pnpm demo:sound   # remix media/raw/demo-silent.mp4 into media/demo.mp4
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  filter,
  hit,
  mix,
  momentaryMax,
  noise,
  peakDb,
  RATE,
  render,
  reverb,
  shape,
  TAU,
  tone,
  Track,
  writeWav,
  type Mono,
} from "./audio.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const FFMPEG = process.env["FFMPEG"] ?? "ffmpeg";

export interface CueFile {
  /** Seconds from the start of recording, with the sound to play. "caption" cues are silent markers. */
  cues: Array<{ t: number; sound: string }>;
  /** [seconds, value] each time the search timeline moved. */
  slider: Array<[number, number]>;
  /** When the sonified playback started and ended. */
  play: number;
  end: number;
  /** The trace that was played, relative to the published run folder. */
  trace: string;
}

// ---------- sound design ----------

function click(seed: number): Mono {
  const transient = shape(filter(noise(0.012, seed), "highpass", 3200, 0.9), (t) =>
    hit(t, 0.0003, 0.0018),
  );
  const body = tone(
    0.05,
    () => 1450 + (seed % 7) * 18,
    (t) => hit(t, 0.0004, 0.0045),
  );
  const thump = tone(
    0.06,
    () => 260,
    (t) => hit(t, 0.001, 0.009),
  );
  const press = mix([
    [transient, 0, 0.9],
    [body, 0, 0.35],
    [thump, 0, 0.3],
  ]);
  // Press, then a softer release 62 ms later, like a real mouse button.
  return mix([
    [press, 0, 1],
    [press, 0.062, 0.45],
  ]);
}

function keyTap(seed: number): Mono {
  const clack = shape(filter(noise(0.04, seed), "bandpass", 2200, 1.1), (t) =>
    hit(t, 0.0005, 0.006),
  );
  const body = tone(
    0.08,
    () => 210,
    (t) => hit(t, 0.001, 0.016),
  );
  const top = tone(
    0.03,
    () => 3100,
    (t) => hit(t, 0.0003, 0.003),
  );
  const press = mix([
    [clack, 0, 1],
    [body, 0, 0.45],
    [top, 0, 0.2],
  ]);
  return mix([
    [press, 0, 1],
    [press, 0.075, 0.35],
  ]);
}

function pop(): Mono {
  const glide = (t: number) => 520 + 480 * Math.min(1, t / 0.035);
  return mix([
    [tone(0.16, glide, (t) => hit(t, 0.002, 0.045)), 0, 1],
    [
      tone(
        0.12,
        (t) => 2 * glide(t),
        (t) => hit(t, 0.002, 0.025),
      ),
      0,
      0.2,
    ],
  ]);
}

/** Band-passed noise sweeping up or down; two noise seeds make it wide. */
function whoosh(up: boolean, seconds: number, seed: number): [Mono, Mono] {
  const from = up ? 350 : 2600;
  const to = up ? 2600 : 350;
  const make = (s: number) =>
    shape(
      filter(
        filter(
          noise(seconds, s),
          "bandpass",
          (t) => from * Math.pow(to / from, Math.min(1, t / seconds)),
          0.9,
        ),
        "lowpass",
        6000,
      ),
      (t) => {
        const p = Math.min(1, t / seconds);
        return Math.pow(Math.sin(Math.PI * p), 2) * (up ? 0.6 + 0.4 * p : 1 - 0.4 * p) * 2.5;
      },
    );
  return [make(seed), make(seed + 7919)];
}

/** Two soft notes falling a fourth (E4 to B3) over a low thump: a rule said no. */
function ruleBroken(): Mono {
  const note = (f: number) =>
    filter(
      render(
        0.26,
        (t) =>
          hit(t, 0.004, 0.09) *
          (Math.sin(TAU * f * t) +
            0.33 * Math.sin(TAU * 3 * f * t) +
            0.2 * Math.sin(TAU * 5 * f * t)),
      ),
      "lowpass",
      1800,
    );
  const sub = tone(
    0.12,
    (t) => 90 - (30 * t) / 0.12,
    (t) => hit(t, 0.002, 0.04),
  );
  return mix([
    [note(329.63), 0, 0.5],
    [note(246.94), 0.13, 0.55],
    [sub, 0, 0.6],
  ]);
}

/** FM bell: carrier at f, modulator at 2f, modulation index decaying. */
function bell(f: number, seconds = 1.8): Mono {
  const out = new Float32Array(Math.round(seconds * RATE));
  let carrier = 0;
  let modulator = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    const index = 2.2 * Math.exp(-t / 0.18);
    out[i] = Math.sin(carrier + Math.sin(modulator) * index) * hit(t, 0.002, 0.55);
    carrier += (TAU * f) / RATE;
    modulator += (TAU * f * 2) / RATE;
  }
  return out;
}

/** A plan was found: A major arpeggio on bells. */
function chime(): Mono {
  return mix([
    [bell(880), 0, 0.5],
    [bell(1108.73), 0.075, 0.45],
    [bell(1318.51), 0.15, 0.42],
    [bell(1760), 0.225, 0.38],
  ]);
}

/** Answered from the skill graph: two warm marimba notes. */
function memoryDing(): Mono {
  const note = (f: number) =>
    render(
      0.9,
      (t) =>
        hit(t, 0.003, 0.28) *
        (Math.sin(TAU * f * t) + 0.25 * Math.sin(TAU * 2 * f * t) * Math.exp(-t / 0.1)),
    );
  return mix([
    [note(659.25), 0, 0.5],
    [note(880), 0.1, 0.5],
  ]);
}

function store(): Mono {
  return render(
    0.6,
    (t) => hit(t, 0.003, 0.2) * (Math.sin(TAU * 440 * t) + 0.2 * Math.sin(TAU * 880 * t)),
  );
}

/** Measurements arrived: three quick rising blips. */
function blips(): Mono {
  const blip = (f: number) =>
    tone(
      0.12,
      () => f,
      (t) => hit(t, 0.002, 0.04),
    );
  return mix([
    [blip(880), 0, 0.6],
    [blip(1108.73), 0.05, 0.6],
    [blip(1318.51), 0.1, 0.6],
  ]);
}

/** A soft chord that swells in and fades out. */
function swell(chord: number[], seconds = 3.2): Mono {
  return render(seconds, (t) => {
    const envelope = Math.min(1, t / 0.5) * Math.exp(-Math.max(0, t - 0.5) / 1.4);
    let s = 0;
    chord.forEach((f, k) => {
      s += (Math.sin(TAU * f * t) + 0.15 * Math.sin(TAU * 2 * f * t)) * (1 - k * 0.1);
    });
    return (s * envelope) / chord.length;
  });
}

const INTRO = [220, 329.63, 440, 554.37];
const OUTRO = [220, 329.63, 440, 554.37, 659.25];

/** A kept move: a short marimba tick. */
function tick(f: number): Mono {
  return render(
    0.16,
    (t) =>
      hit(t, 0.0015, 0.045) *
      (Math.sin(TAU * f * t) + 0.22 * Math.sin(TAU * 3.98 * f * t) * Math.exp(-t / 0.01)),
  );
}

/** A cut move: a low, muffled knock. */
function tock(): Mono {
  const body = tone(
    0.1,
    (t) => 170 - (50 * t) / 0.1,
    (t) => hit(t, 0.001, 0.025),
  );
  const knock = shape(filter(noise(0.05, 99), "lowpass", 900), (t) => hit(t, 0.0005, 0.008));
  return mix([
    [body, 0, 0.8],
    [knock, 0, 0.5],
  ]);
}

/** A model call: a quiet rising blip. */
function modelBlip(): Mono {
  return filter(
    tone(
      0.1,
      (t) => 600 + 160 * Math.min(1, t / 0.04),
      (t) => hit(t, 0.003, 0.035),
    ),
    "lowpass",
    2000,
  );
}

/** A quiet open-fifth drone in A (A2, E3, A3, E4), breathing slowly, fading in and out. */
function bed(seconds: number): [Mono, Mono] {
  const voices = [
    { f: 110, pan: -0.4, lfo: 0.07 },
    { f: 164.81, pan: 0.4, lfo: 0.11 },
    { f: 220, pan: -0.2, lfo: 0.09 },
    { f: 329.63, pan: 0.3, lfo: 0.13 },
  ];
  const n = Math.round(seconds * RATE);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const fade = Math.min(1, t / 3, (seconds - t) / 3);
    let l = 0;
    let r = 0;
    voices.forEach((v, k) => {
      const amp = 0.013 * (0.55 + 0.45 * Math.sin(TAU * v.lfo * t + k));
      const s = (Math.sin(TAU * v.f * t) + 0.12 * Math.sin(TAU * 2 * v.f * t)) * amp;
      const angle = ((v.pan + 1) * Math.PI) / 4;
      l += s * Math.cos(angle) * Math.SQRT2;
      r += s * Math.sin(angle) * Math.SQRT2;
    });
    left[i] = l * fade;
    right[i] = r * fade;
  }
  return [left, right];
}

/** A major pentatonic, A4 to A6: ticks climb this as the search nears the goal. */
const SCALE = [440, 493.88, 554.37, 659.25, 739.99, 880, 987.77, 1108.73, 1318.51, 1479.98, 1760];

/**
 * How loud each sound is on its own: momentary loudness in LUFS (BS.1770,
 * 400 ms). Gains are derived from these, so a sound can be redesigned without
 * rebalancing the mix. A plan being found is the loudest moment; the whole
 * mix lands near -20 LUFS integrated. Clicks and key taps sit low because
 * their energy is packed into a few milliseconds.
 */
const LEVELS = {
  solved: -11,
  error: -13,
  memory: -14,
  outro: -14,
  intro: -15,
  "solved-soft": -15,
  data: -17,
  "memory-store": -18,
  pop: -19,
  "card-in": -20,
  "card-out": -21,
  page: -22,
  scroll: -23,
  // One event each; the search plays about 13 a second, so together they sit near -18.
  tick: -26,
  tock: -28,
  "model-call": -29,
  click: -27,
  key: -28,
  bed: -30,
} as const;
type Level = keyof typeof LEVELS;

// ---------- timing ----------

function ffmpeg(args: string[]): string {
  const r = spawnSync(FFMPEG, ["-hide_banner", ...args], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  if (r.error)
    throw new Error(`ffmpeg could not run (${r.error.message}). Set FFMPEG to its path.`);
  return `${r.stdout}\n${r.stderr}`;
}

function videoSeconds(video: string): number {
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(ffmpeg(["-i", video]));
  if (!m) throw new Error(`could not read the duration of ${video}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** [video seconds, luma statistic] for each frame of a cropped strip, from `from` for `seconds`. */
function luma(
  video: string,
  crop: string,
  stat: "YAVG" | "YMIN",
  from: number,
  seconds: number,
): Array<[number, number]> {
  const start = Math.max(0, from);
  const out = ffmpeg([
    "-nostats",
    "-ss",
    start.toFixed(3),
    "-t",
    seconds.toFixed(3),
    "-i",
    video,
    "-vf",
    `crop=${crop},signalstats,metadata=print:key=lavfi.signalstats.${stat}:file=-`,
    "-an",
    "-f",
    "null",
    "-",
  ]);
  const frames: Array<[number, number]> = [];
  let time = 0;
  for (const line of out.split("\n")) {
    const pts = /pts_time:([\d.]+)/.exec(line);
    if (pts) time = start + Number(pts[1]);
    const v = new RegExp(`${stat}=([\\d.]+)`).exec(line);
    if (v) frames.push([time, Number(v[1])]);
  }
  return frames;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/**
 * When a fade starts in the video, near recorder time `cue`: the first frame
 * whose strip moved past `ratio` of the way from its earlier level to `target`.
 */
function fadeAt(
  video: string,
  crop: string,
  stat: "YAVG" | "YMIN",
  cue: number,
  target: number,
  ratio: number,
): number | null {
  const frames = luma(video, crop, stat, cue - 1.5, 3);
  const base = median(frames.filter(([t]) => t < cue - 0.3).map(([, v]) => v));
  if (base === undefined) return null;
  const level = base + (target - base) * ratio;
  const hit = frames.find(([t, v]) => t > cue - 1.2 && (target > base ? v > level : v < level));
  return hit ? hit[0] : null;
}

/**
 * Maps recorder time (seconds since the page opened) to video time, from two
 * anchors: the first caption fading in (the bottom-center strip turns dark;
 * the 180 ms ease-out fade is half done after about 60 ms) and the end card
 * fading in (the top strip, which holds the dark navigation text, turns
 * light). Two anchors also absorb clock drift between the page and the
 * recording. Falls back to one anchor, then to no shift.
 */
function syncMap(video: string, cues: CueFile["cues"]): (t: number) => number {
  const caption = cues.find((c) => c.sound === "caption")?.t;
  const card = cues.filter((c) => c.sound === "card-in").at(-1)?.t;
  const a = caption === undefined ? null : fadeAt(video, "520:36:700:992", "YAVG", caption, 0, 0.5);
  const b = card === undefined ? null : fadeAt(video, "1920:110:0:0", "YMIN", card, 240, 0.12);
  if (a === null || caption === undefined) return (t) => t;
  const shift = a - (caption + 0.06);
  if (Math.abs(shift) > 3) return (t) => t;
  if (b === null || card === undefined || card - caption < 10) return (t) => t + shift;
  const scale = (b - a) / (card + 0.02 - (caption + 0.06));
  if (Math.abs(scale - 1) > 0.01) return (t) => t + shift;
  return (t) => a + (t - (caption + 0.06)) * scale;
}

// ---------- assembly ----------

interface TraceEvent {
  type: string;
  h?: number;
  status?: { h: number };
  usage?: { calls: number };
}

export interface SoundResult {
  /** Seconds added to recorder time to get video time, at the start and at the end. */
  shiftStart: number;
  shiftEnd: number;
  seconds: number;
  /** Highest sample of the mix before the limiter. */
  mixPeakDb: number;
  /** Measured on the final file (EBU R128). */
  lufs: number;
  truePeakDb: number;
  counts: Record<string, number>;
}

/** Integrated loudness and true peak of a file's audio, measured by ffmpeg (EBU R128). */
function loudness(file: string): { lufs: number; truePeakDb: number } {
  const out = ffmpeg([
    "-nostats",
    "-i",
    file,
    "-vn",
    "-af",
    "ebur128=peak=true",
    "-f",
    "null",
    "-",
  ]);
  const summary = out.slice(out.lastIndexOf("Summary:"));
  const lufs = /I:\s+(-?[\d.]+) LUFS/.exec(summary);
  const peak = /Peak:\s+(-?[\d.]+) dBFS/.exec(summary);
  if (!lufs) throw new Error(`could not measure the loudness of ${file}`);
  return { lufs: Number(lufs[1]), truePeakDb: peak ? Number(peak[1]) : -120 };
}

/**
 * Synthesize the soundtrack for `silent` from the cue file and mux it into
 * `out`. Each sound plays at its LEVELS loudness, shifted by `gainDb`
 * (S2RL_DEMO_GAIN); a look-ahead limiter keeps peaks under -2.5 dBFS.
 */
export function addSound(options: {
  silent: string;
  cues: string;
  out: string;
  wav: string;
  bed?: boolean;
  gainDb?: number;
}): SoundResult {
  const file = JSON.parse(readFileSync(options.cues, "utf8")) as CueFile;
  const seconds = videoSeconds(options.silent);
  const video = syncMap(options.silent, file.cues);
  const track = new Track(seconds);
  const send = new Track(seconds);
  const counts: Record<string, number> = {};
  const count = (k: string) => {
    counts[k] = (counts[k] ?? 0) + 1;
  };
  let seed = 1;
  let intro = true;
  const gains = new Map<string, number>();
  /** The gain that puts a sound at its level, measured once per sound (and per pitch for ticks). */
  const gain = (level: Level, left: Mono, right: Mono = left, key: string = level): number => {
    let g = gains.get(key);
    if (g === undefined) {
      g = 10 ** ((LEVELS[level] - momentaryMax(left, right)) / 20);
      gains.set(key, g);
    }
    return g;
  };
  /** Place a mono sound; `wet` is its reverb send relative to the dry level. */
  const mono = (level: Level, s: Mono, at: number, pan = 0, wet = 0) => {
    const g = gain(level, s);
    track.add(s, at, g, pan);
    if (wet > 0) send.add(s, at, g * wet);
  };
  const stereo = (level: Level, [l, r]: [Mono, Mono], at: number) => {
    track.addStereo(l, r, at, gain(level, l, r));
  };

  for (const c of file.cues) {
    const at = video(c.t);
    switch (c.sound) {
      case "caption":
        continue;
      case "click":
        mono("click", click(seed++), at, 0.15);
        break;
      case "key":
        mono("key", keyTap(seed++), at, -0.1);
        break;
      case "pop":
        mono("pop", pop(), at, 0, 0.4);
        break;
      case "page":
        stereo("page", whoosh(true, 0.32, seed++), at - 0.05);
        break;
      case "scroll":
        stereo("scroll", whoosh(false, 0.5, seed++), at);
        break;
      case "card-in":
        stereo("card-in", whoosh(true, 0.55, seed++), at - 0.15);
        if (intro) {
          mono("intro", swell(INTRO), at, 0, 2.5);
          intro = false;
        }
        break;
      case "card-out":
        stereo("card-out", whoosh(false, 0.45, seed++), at);
        break;
      case "error":
        mono("error", ruleBroken(), at, 0, 0.27);
        break;
      case "solved":
        mono("solved", chime(), at, 0, 1.3);
        break;
      case "solved-soft":
        mono("solved-soft", chime(), at, 0, 1.6);
        break;
      case "memory-store":
        mono("memory-store", store(), at);
        break;
      case "memory":
        mono("memory", memoryDing(), at, 0, 0.9);
        break;
      case "data":
        mono("data", blips(), at);
        break;
      case "outro":
        mono("outro", swell(OUTRO), at, 0, 2);
        break;
      default:
        console.warn(`unknown sound cue "${c.sound}" at ${c.t.toFixed(2)}s`);
        continue;
    }
    count(c.sound);
  }

  // The search, sonified from its trace while the timeline played.
  const tracePath = join(ROOT, "apps/web/public/data/runs/ladder", file.trace);
  if (existsSync(tracePath)) {
    const events = readFileSync(tracePath, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as TraceEvent);
    const hMax = Math.max(1, events.find((e) => e.type === "start")?.status?.h ?? 1);
    const ticks = new Map<number, Mono>();
    const knock = tock();
    const blip = modelBlip();
    let previous = 0;
    for (const [t, value] of file.slider.filter(
      ([t]) => t >= file.play - 0.05 && t <= file.end + 0.05,
    )) {
      const jump = value - previous;
      if (jump >= 1 && jump <= 3) {
        for (let k = previous + 1, n = 0; k <= value; k++, n++) {
          const e = events[k];
          if (!e) continue;
          const at = video(t) + n * 0.012;
          const pan = ((k % 5) - 2) * 0.12;
          if (e.type === "child") {
            const progress = 1 - Math.min(1, Math.max(0, (e.h ?? hMax) / hMax));
            const f = SCALE[Math.round(progress * (SCALE.length - 1))] ?? 880;
            if (!ticks.has(f)) ticks.set(f, tick(f));
            const s = ticks.get(f) as Mono;
            track.add(s, at, gain("tick", s, s, `tick-${f}`), pan);
            count("search-kept");
          } else if (e.type === "prune") {
            track.add(knock, at, gain("tock", knock), -pan);
            count("search-cut");
          } else if (e.type === "propose" && (e.usage?.calls ?? 0) > 0) {
            track.add(blip, at, gain("model-call", blip), 0.2);
            count("search-model-call");
          }
        }
      }
      previous = value;
    }
  }

  if (options.bed !== false) stereo("bed", bed(seconds), 0);
  track.addTrack(reverb(send), 0.9);
  const mixPeakDb = peakDb(track);
  writeWav(options.wav, track);
  const gainDb = options.gainDb ?? Number(process.env["S2RL_DEMO_GAIN"] ?? 0);
  ffmpeg([
    "-loglevel",
    "error",
    "-y",
    "-i",
    options.silent,
    "-i",
    options.wav,
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-c:v",
    "copy",
    "-af",
    `volume=${gainDb.toFixed(2)}dB,alimiter=limit=0.75:attack=2:release=80:level=0:latency=1`,
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-shortest",
    "-movflags",
    "+faststart",
    options.out,
  ]);
  return {
    shiftStart: video(0),
    shiftEnd: video(seconds) - seconds,
    seconds,
    mixPeakDb: mixPeakDb + gainDb,
    ...loudness(options.out),
    counts,
  };
}

/** Waveform (peaks) of a file's soundtrack, to check placement and levels without listening. */
export function waveform(file: string, png: string): void {
  ffmpeg([
    "-loglevel",
    "error",
    "-y",
    "-i",
    file,
    "-filter_complex",
    "[0:a]showwavespic=s=1800x360:split_channels=1:filter=peak",
    "-frames:v",
    "1",
    png,
  ]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const raw = join(ROOT, "media", "raw");
  const result = addSound({
    silent: join(raw, "demo-silent.mp4"),
    cues: join(raw, "demo-cues.json"),
    wav: join(raw, "demo-audio.wav"),
    out: join(ROOT, "media", "demo.mp4"),
    bed: process.env["S2RL_DEMO_BED"] !== "0",
  });
  waveform(join(ROOT, "media", "demo.mp4"), join(raw, "waveform.png"));
  console.log(JSON.stringify(result, null, 2));
}
