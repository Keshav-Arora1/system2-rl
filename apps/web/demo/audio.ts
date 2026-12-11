/**
 * A small synthesizer for the demo video's soundtrack.
 *
 * Every sound is built from oscillators, noise, envelopes and filters in plain
 * TypeScript: no audio library, no downloaded samples, nothing to license.
 * Output is 48 kHz stereo, written as 16-bit WAV for ffmpeg to mux.
 */
import { writeFileSync } from "node:fs";

export const RATE = 48_000;
export const TAU = Math.PI * 2;

/** One channel of samples, nominally in [-1, 1]. */
export type Mono = Float32Array;

/** Deterministic noise (mulberry32), so a remix sounds the same every time. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A mono buffer of `seconds`, filled sample by sample from f(t). */
export function render(seconds: number, f: (t: number) => number): Mono {
  const out = new Float32Array(Math.max(1, Math.round(seconds * RATE)));
  for (let i = 0; i < out.length; i++) out[i] = f(i / RATE);
  return out;
}

/** A sine with a time-varying frequency; the phase is integrated, so glides stay smooth. */
export function tone(
  seconds: number,
  freq: (t: number) => number,
  amp: (t: number) => number,
): Mono {
  const out = new Float32Array(Math.max(1, Math.round(seconds * RATE)));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    out[i] = Math.sin(phase) * amp(t);
    phase += (TAU * freq(t)) / RATE;
  }
  return out;
}

export function noise(seconds: number, seed: number): Mono {
  const next = random(seed);
  return render(seconds, () => next() * 2 - 1);
}

/** Percussive envelope: linear attack, exponential decay. */
export function hit(t: number, attack: number, decay: number): number {
  if (t < 0) return 0;
  return Math.min(1, t / attack) * Math.exp(-t / decay);
}

/** Multiply a sound by an envelope. */
export function shape(sound: Mono, envelope: (t: number) => number): Mono {
  const out = new Float32Array(sound.length);
  for (let i = 0; i < sound.length; i++) out[i] = (sound[i] ?? 0) * envelope(i / RATE);
  return out;
}

/** Sum [sound, offset in seconds, gain] parts into one buffer. */
export function mix(parts: ReadonlyArray<readonly [Mono, number, number]>): Mono {
  let length = 1;
  for (const [sound, at] of parts) length = Math.max(length, Math.round(at * RATE) + sound.length);
  const out = new Float32Array(length);
  for (const [sound, at, gain] of parts) {
    const start = Math.round(at * RATE);
    for (let i = 0; i < sound.length; i++)
      out[start + i] = (out[start + i] ?? 0) + (sound[i] ?? 0) * gain;
  }
  return out;
}

export type FilterType = "lowpass" | "highpass" | "bandpass";

/** RBJ-cookbook biquad. Passing a function as `freq` sweeps the cutoff over time. */
export function filter(
  input: Mono,
  type: FilterType,
  freq: number | ((t: number) => number),
  q = Math.SQRT1_2,
): Mono {
  const out = new Float32Array(input.length);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;
  const set = (f: number) => {
    const w0 = (TAU * Math.min(Math.max(f, 10), RATE * 0.45)) / RATE;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    if (type === "lowpass") {
      b0 = (1 - cos) / 2 / a0;
      b1 = (1 - cos) / a0;
      b2 = b0;
    } else if (type === "highpass") {
      b0 = (1 + cos) / 2 / a0;
      b1 = -(1 + cos) / a0;
      b2 = b0;
    } else {
      b0 = alpha / a0;
      b1 = 0;
      b2 = -alpha / a0;
    }
    a1 = (-2 * cos) / a0;
    a2 = (1 - alpha) / a0;
  };
  const sweep = typeof freq === "function" ? freq : null;
  if (!sweep) set(freq as number);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    if (sweep && i % 32 === 0) set(sweep(i / RATE));
    const x = input[i] ?? 0;
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

/** A stereo buffer, usually the length of the video. */
export class Track {
  readonly left: Float32Array;
  readonly right: Float32Array;

  constructor(seconds: number) {
    const n = Math.max(1, Math.round(seconds * RATE));
    this.left = new Float32Array(n);
    this.right = new Float32Array(n);
  }

  get seconds(): number {
    return this.left.length / RATE;
  }

  /** Place a mono sound at `at` seconds. `pan` runs from -1 (left) to 1 (right), equal power. */
  add(sound: Mono, at: number, gain = 1, pan = 0): void {
    const angle = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4;
    this.#place(
      sound,
      sound,
      at,
      gain * Math.cos(angle) * Math.SQRT2,
      gain * Math.sin(angle) * Math.SQRT2,
    );
  }

  addStereo(left: Mono, right: Mono, at: number, gain = 1): void {
    this.#place(left, right, at, gain, gain);
  }

  addTrack(other: Track, gain = 1): void {
    this.#place(other.left, other.right, 0, gain, gain);
  }

  #place(left: Mono, right: Mono, at: number, leftGain: number, rightGain: number): void {
    const start = Math.round(at * RATE);
    const n = this.left.length;
    for (let i = 0; i < left.length; i++) {
      const j = start + i;
      if (j < 0) continue;
      if (j >= n) break;
      this.left[j] = (this.left[j] ?? 0) + (left[i] ?? 0) * leftGain;
      this.right[j] = (this.right[j] ?? 0) + (right[i] ?? 0) * rightGain;
    }
  }
}

/** A small Freeverb-style reverb (4 damped combs, 2 allpasses per channel). Returns the wet signal only. */
export function reverb(input: Track, room = 0.84, damp = 0.3): Track {
  const scale = RATE / 44_100;
  const run = (x: Float32Array, spread: number): Float32Array => {
    const wet = new Float32Array(x.length);
    for (const base of [1557, 1617, 1491, 1422]) {
      const size = Math.round(base * scale) + spread;
      const line = new Float32Array(size);
      let index = 0;
      let low = 0;
      for (let i = 0; i < x.length; i++) {
        const out = line[index] ?? 0;
        low = out * (1 - damp) + low * damp;
        line[index] = (x[i] ?? 0) * 0.05 + low * room;
        index = index + 1 === size ? 0 : index + 1;
        wet[i] = (wet[i] ?? 0) + out;
      }
    }
    let signal = wet;
    for (const base of [556, 441]) {
      const size = Math.round(base * scale) + spread;
      const line = new Float32Array(size);
      let index = 0;
      const next = new Float32Array(signal.length);
      for (let i = 0; i < signal.length; i++) {
        const delayed = line[index] ?? 0;
        const value = signal[i] ?? 0;
        next[i] = delayed - value;
        line[index] = value + delayed * 0.5;
        index = index + 1 === size ? 0 : index + 1;
      }
      signal = next;
    }
    return signal;
  };
  const out = new Track(input.seconds);
  out.left.set(run(input.left, 0));
  out.right.set(run(input.right, 23));
  return out;
}

/** One biquad section in direct form I, with a0 already divided out. */
function biquad(x: Mono, b0: number, b1: number, b2: number, a1: number, a2: number): Mono {
  const y = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i] ?? 0;
    const out = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = v;
    y2 = y1;
    y1 = out;
    y[i] = out;
  }
  return y;
}

/** ITU-R BS.1770 K-weighting: the published 48 kHz coefficients (RATE is 48 kHz). */
function kWeight(x: Mono): Mono {
  const shelf = biquad(
    x,
    1.53512485958697,
    -2.69169618940638,
    1.19839281085285,
    -1.69065929318241,
    0.73248077421585,
  );
  return biquad(shelf, 1, -2, 1, -1.99004745483398, 0.99007225036621);
}

/**
 * Highest momentary loudness (BS.1770, 400 ms windows every 100 ms) in LUFS.
 * Pass the same buffer twice for a mono sound placed in the center of the mix.
 */
export function momentaryMax(left: Mono, right: Mono): number {
  const window = Math.round(0.4 * RATE);
  const hop = Math.round(0.1 * RATE);
  const squares = (x: Mono) => {
    const k = kWeight(x);
    const sums = new Float64Array(Math.max(k.length, window) + 1);
    for (let i = 0; i < sums.length - 1; i++) sums[i + 1] = (sums[i] ?? 0) + (k[i] ?? 0) ** 2;
    return sums;
  };
  const l = squares(left);
  const r = squares(right);
  let best = 0;
  for (let start = 0; start + window < l.length; start += hop) {
    const power =
      ((l[start + window] ?? 0) - (l[start] ?? 0) + (r[start + window] ?? 0) - (r[start] ?? 0)) /
      window;
    best = Math.max(best, power);
  }
  return best > 0 ? -0.691 + 10 * Math.log10(best) : -120;
}

/** Highest absolute sample of the track, in dB relative to full scale. */
export function peakDb(track: Track): number {
  let peak = 0;
  for (const ch of [track.left, track.right])
    for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i] ?? 0));
  return peak > 0 ? 20 * Math.log10(peak) : -120;
}

/**
 * Write a 32-bit float stereo WAV. Float keeps peaks above full scale intact,
 * so the limiter in the mux step, not this writer, decides what happens to them.
 */
export function writeWav(path: string, track: Track): void {
  const n = track.left.length;
  const data = Buffer.alloc(44 + n * 8);
  data.write("RIFF", 0, "ascii");
  data.writeUInt32LE(36 + n * 8, 4);
  data.write("WAVE", 8, "ascii");
  data.write("fmt ", 12, "ascii");
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(3, 20); // IEEE float
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(RATE, 24);
  data.writeUInt32LE(RATE * 8, 28);
  data.writeUInt16LE(8, 32);
  data.writeUInt16LE(32, 34);
  data.write("data", 36, "ascii");
  data.writeUInt32LE(n * 8, 40);
  for (let i = 0; i < n; i++) {
    data.writeFloatLE(track.left[i] ?? 0, 44 + i * 8);
    data.writeFloatLE(track.right[i] ?? 0, 48 + i * 8);
  }
  writeFileSync(path, data);
}
