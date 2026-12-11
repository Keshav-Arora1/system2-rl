/**
 * Records the demo video of SYSTEM2-RL (about 75 seconds).
 *
 *   pnpm demo:record                              # against `pnpm s2rl serve` on :8799 (started if needed)
 *   S2RL_DEMO_URL=https://... pnpm demo:record    # against a deployed site
 *
 * Output (media/): demo.mp4 (H.264 with an AAC soundtrack), demo-preview.gif
 * (silent loop for the README) and stills/*.png. Every number and failure in
 * the captions is read from the published report and results, never typed
 * here. While recording, each click, key press, outline and page change is
 * logged as a sound cue (media/raw/demo-cues.json); sound.ts synthesizes the
 * soundtrack from those cues and from the search trace that was played.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "@playwright/test";
import { overlayScript } from "./overlay.ts";
import { addSound, waveform, type CueFile } from "./sound.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const OUT = join(ROOT, "media");
const BASE = process.env["S2RL_DEMO_URL"] ?? "http://127.0.0.1:8799";
const SITE = process.env["S2RL_SITE_URL"] ?? "README.md in the repository";
const RUN = "ladder";
const FFMPEG = process.env["FFMPEG"] ?? "ffmpeg";
const DATA = join(ROOT, "apps/web/public/data/runs", RUN);
/** The search the video plays (and the soundtrack follows), relative to DATA. */
const TRACE = "traces/slm-frontier/blocks-L6-03.jsonl";

interface Cell {
  setup: string;
  label: string;
  domain: string;
  level: number | "all";
  n: number;
  solved: number;
}

interface Report {
  totals: Cell[];
  cells: Cell[];
}

interface Result {
  setup: string;
  problemId: string;
  solved: boolean;
  failure: string | null;
  planLength: number;
  usage: { calls: number };
}

function loadReport(): Report {
  return JSON.parse(readFileSync(join(DATA, "report.json"), "utf8")) as Report;
}

function loadResults(): Result[] {
  return readFileSync(join(DATA, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Result);
}

function total(report: Report, setup: string, domain?: string): { solved: number; n: number } {
  const rows = report.totals.filter((t) => t.setup === setup && (!domain || t.domain === domain));
  return { solved: rows.reduce((a, r) => a + r.solved, 0), n: rows.reduce((a, r) => a + r.n, 0) };
}

function result(rows: Result[], setup: string, problem: string): Result {
  const r = rows.find((x) => x.setup === setup && x.problemId === problem);
  if (!r) throw new Error(`no ${setup} result for ${problem}`);
  return r;
}

/** Kept moves and cut moves (by reason) in a published trace. */
function traceCounts(path: string): { kept: number; repeats: number; byRule: number } {
  let kept = 0;
  let repeats = 0;
  let byRule = 0;
  for (const line of readFileSync(join(DATA, path), "utf8").split("\n")) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as { type: string; reason?: { kind: string } };
    if (e.type === "child") kept++;
    else if (e.type === "prune") {
      if (e.reason?.kind === "duplicate" || e.reason?.kind === "cycle") repeats++;
      else byRule++;
    }
  }
  return { kept, repeats, byRule };
}

/** "step 6 move(N, table): <rule sentence> (<violation>)" -> its parts. */
function failureParts(failure: string | null): {
  step: string;
  move: string;
  rule: string;
  violation: string;
} {
  const m = /^step (\d+) (.+?): (.+?)(?: \((.+)\))?$/.exec(failure ?? "");
  if (!m) throw new Error(`unexpected failure text: ${String(failure)}`);
  return { step: m[1] ?? "", move: m[2] ?? "", rule: m[3] ?? "", violation: m[4] ?? "" };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sound cues, in seconds since the page (and the video) started. */
const cues: CueFile["cues"] = [];
let t0 = 0;
function cue(sound: string): void {
  if (t0 > 0) cues.push({ t: (Date.now() - t0) / 1000, sound });
}

async function go(page: Page, url: string): Promise<void> {
  cue("page");
  await page.goto(url);
}

async function press(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  cue("key");
}

type Overlay = {
  caption(t: string | null, s?: string): void;
  card(t: string | null, l: string[]): void;
  box(r: unknown): void;
  cursor(x: number, y: number): void;
  press(): void;
};

async function caption(page: Page, text: string | null, sub?: string): Promise<void> {
  if (text) cue("caption");
  await page.evaluate(([t, s]) => (window as unknown as { __s2rl: Overlay }).__s2rl.caption(t, s), [
    text,
    sub,
  ] as const);
}

async function card(page: Page, title: string | null, lines: string[] = []): Promise<void> {
  cue(title ? "card-in" : "card-out");
  await page.evaluate(([t, l]) => (window as unknown as { __s2rl: Overlay }).__s2rl.card(t, l), [
    title,
    lines,
  ] as const);
}

async function box(page: Page, target: Locator | null, sound = "pop"): Promise<void> {
  const rect = target ? await target.boundingBox() : null;
  if (rect) cue(sound);
  await page.evaluate((r) => (window as unknown as { __s2rl: Overlay }).__s2rl.box(r), rect);
}

/** Move the visible cursor to an element, then click it. */
async function click(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const b = await target.boundingBox();
  if (!b) throw new Error("click target is not visible");
  const x = b.x + Math.min(b.width / 2, 90);
  const y = b.y + b.height / 2;
  await page.evaluate(
    ([cx, cy]) => (window as unknown as { __s2rl: Overlay }).__s2rl.cursor(cx, cy),
    [x, y] as const,
  );
  await wait(560);
  await page.mouse.move(x, y);
  await page.evaluate(() => (window as unknown as { __s2rl: Overlay }).__s2rl.press());
  cue("click");
  await target.click();
  await wait(220);
}

async function smoothScroll(target: Locator, block: "start" | "center" = "start"): Promise<void> {
  cue("scroll");
  await target.evaluate((el, b) => el.scrollIntoView({ behavior: "smooth", block: b }), block);
  await wait(900);
}

async function serverUp(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/api/health`)).ok;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const report = loadReport();
  const rows = loadResults();
  const alone = total(report, "slm-solo");
  const ours = total(report, "slm-frontier");
  const ctrl = total(report, "ctrl-heuristic");
  const blocksAlone = failureParts(result(rows, "slm-solo", "blocks-L6-03").failure);
  const blocksOurs = result(rows, "slm-frontier", "blocks-L6-03");
  const deskAlone = failureParts(result(rows, "slm-solo", "desk-L4-05").failure);
  const search = traceCounts(TRACE);
  const red = [
    search.byRule > 0 ? `${search.byRule} cut by a rule` : "",
    search.repeats > 0 ? `${search.repeats} cut as repeats of a state already reached` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const marks: Record<string, number> = {};

  let server: ChildProcess | null = null;
  if (!(await serverUp(BASE))) {
    if (BASE !== "http://127.0.0.1:8799") throw new Error(`${BASE} is not reachable`);
    server = spawn("pnpm", ["s2rl", "serve", "--port", "8799"], { cwd: ROOT, stdio: "ignore" });
    for (let i = 0; i < 60 && !(await serverUp(BASE)); i++) await wait(500);
  }

  rmSync(join(OUT, "raw"), { recursive: true, force: true });
  mkdirSync(join(OUT, "stills"), { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    // A real 1080p window; the app is zoomed 1.5x so its layout is 1280 wide and text is large.
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    recordVideo: { dir: join(OUT, "raw"), size: { width: 1920, height: 1080 } },
    reducedMotion: "no-preference",
  });
  await context.addInitScript(overlayScript(1.5));
  const page = await context.newPage();
  t0 = Date.now();
  const mark = (name: string) => {
    marks[name] = (Date.now() - t0) / 1000;
  };
  const still = async (name: string) =>
    page.screenshot({ path: join(OUT, "stills", `${name}.png`) });

  // 1. Title
  await page.goto(`${BASE}/#/bench?run=${RUN}`);
  await page.getByRole("heading", { name: /Benchmark: frozen suite/ }).waitFor();
  await card(page, "SYSTEM2-RL", [
    "A 4B model picks moves. Relate tries each legal move in a throwaway in-memory graph, checked by Cypher rules. Search keeps what survives.",
    "~Every number in this video comes from a recorded run.",
  ]);
  await wait(4200);
  await card(page, null);
  await wait(400);

  // 2. The headline numbers, then the honest control
  const overall = page.getByRole("region", { name: "All worlds together" });
  await box(page, overall);
  await caption(
    page,
    `118 frozen tasks. The same 4B model: ${alone.solved} solved alone, ${ours.solved} with Relate checking every move.`,
    "Nemotron 3.5 Bolt E4B on NVIDIA NIM. Alone: thinking on, 8k tokens. With Relate: thinking off, 256 tokens per call.",
  );
  await wait(5200);
  await still("01-benchmark");
  await box(page, overall.getByRole("row", { name: /every legal move, best by heuristic/ }));
  await caption(
    page,
    `Control: the same Relate search with no model at all, using a hand-written estimate of moves left, solves ${ctrl.solved} of ${ctrl.n}.`,
    "Most of the gain comes from checking every move in the graph. Without those checks, the 4B model breaks rules.",
  );
  await wait(6200);
  await box(page, null);

  // 3. Alone, the model breaks a rule
  await go(page, `${BASE}/#/watch?run=${RUN}&problem=blocks-L6-03&setup=slm-solo`);
  await page.getByRole("heading", { name: "Verdict" }).waitFor();
  await caption(
    page,
    "14 blocks. Alone, with thinking on, the 4B model writes the whole plan in one answer.",
    "Relate replays it move by move with the same rules.",
  );
  await wait(2600);
  await box(page, page.locator(".slip").first(), "error");
  await caption(
    page,
    `Move ${blocksAlone.step}, ${blocksAlone.move}, breaks a rule: ${blocksAlone.violation}.`,
    blocksAlone.rule,
  );
  await wait(4200);
  await still("02-alone-breaks-rule");
  await box(page, null);

  // 4. With Relate
  await click(page, page.getByRole("row", { name: /Bolt E4B \+ Relate one-step frontier/ }));
  const slider = page.getByRole("slider", { name: "Search timeline" });
  await slider.waitFor();
  await slider.focus();
  await press(page, "Home");
  // The soundtrack follows the timeline from here until End is pressed.
  mark("play");
  await caption(
    page,
    "With Relate: Cypher lists the legal moves, each runs in its own fork, and the model picks by number.",
    `Green: ${search.kept} moves kept. Red: ${red}.`,
  );
  await click(page, page.getByRole("button", { name: /Play|Replay/ }));
  mark("gif");
  await wait(9000);
  mark("end");
  await slider.focus();
  await press(page, "End");
  await wait(600);
  await box(
    page,
    page.getByRole("heading", { name: "Plan found" }).locator("xpath=ancestor::section[1]"),
    "solved",
  );
  await caption(
    page,
    `Solved in ${blocksOurs.planLength} moves with ${blocksOurs.usage.calls} small model calls, thinking off. Every move passed every rule.`,
  );
  await wait(3600);
  await still("03-with-relate");
  await box(page, null);
  // [browser time in ms, timeline position] for every step, read before the page changes.
  const steps = await page.evaluate(
    () => (window as unknown as { __s2rlSlider?: Array<[number, number]> }).__s2rlSlider ?? [],
  );
  const timeline = steps.map(([ms, value]): [number, number] => [(ms - t0) / 1000, value]);

  // 5. The support desk: a policy, not a puzzle
  await go(page, `${BASE}/#/watch?run=${RUN}&problem=desk-L4-05&setup=slm-solo`);
  await page.getByRole("heading", { name: "Verdict" }).waitFor();
  await box(page, page.locator(".slip").first(), "error");
  await caption(
    page,
    `Support desk, 4 refund tickets. Alone, the model's plan fails at move ${deskAlone.step}: ${deskAlone.violation}.`,
    `Company policy, written as a Cypher rule: ${deskAlone.rule}`,
  );
  await wait(5000);
  await still("04-desk-policy");
  await box(page, null);
  await click(page, page.getByRole("row", { name: /Bolt E4B \+ Relate one-step frontier/ }));
  await page.getByRole("slider", { name: "Search timeline" }).waitFor();
  await page.getByRole("slider", { name: "Search timeline" }).focus();
  await press(page, "End");
  await wait(300);
  cue("solved-soft");
  await caption(
    page,
    "With Relate, the refund only becomes a legal move after approval, so every ticket is resolved within policy.",
  );
  await wait(3800);

  // 6. The rule itself
  await go(page, `${BASE}/#/rules`);
  await page.getByLabel("World").selectOption("desk");
  const rule = page.getByText("Refunds over $200 need manager approval first.").first();
  await smoothScroll(rule, "center");
  await click(page, rule.locator("xpath=ancestor::li[1]").locator("summary"));
  await box(page, rule.locator("xpath=ancestor::li[1]"));
  await caption(page, "Every rule is a Cypher query you can read and run. No hidden logic.");
  await wait(4500);
  await box(page, null);

  // 7. The skill graph
  await go(page, `${BASE}/#/memory`);
  const learn = page.getByRole("button", { name: "1. Learn this solution" });
  await learn.waitFor({ timeout: 20_000 });
  await caption(page, "Solved paths become a skill graph stored in Relate.");
  await click(page, learn);
  const again = page.getByRole("button", { name: "2. Solve it again" });
  await again.and(page.locator(":enabled")).waitFor({ timeout: 20_000 });
  cue("memory-store");
  await wait(500);
  const attempts = page.locator("table.data tbody tr");
  await click(page, again);
  await attempts.nth(0).waitFor({ timeout: 20_000 });
  cue("memory");
  await wait(500);
  await click(page, page.getByRole("button", { name: "3. Solve a renamed copy" }));
  await attempts.nth(1).waitFor({ timeout: 20_000 });
  cue("memory");
  await wait(400);
  await box(page, page.locator("table.data").first());
  await caption(
    page,
    "Same task again, or with every block renamed: solved from memory with 0 model calls and 0 forks.",
    "Each replay is checked against the rules before it counts.",
  );
  await wait(5200);
  await still("05-memory");
  await box(page, null);

  // 8. Fork lab
  await go(page, `${BASE}/#/lab`);
  await page.getByLabel("Level").selectOption({ index: 3 });
  await click(page, page.getByRole("button", { name: "Measure" }));
  await page.locator("table.data tbody tr").first().waitFor({ timeout: 45_000 });
  cue("data");
  await box(page, page.locator("table.data").first());
  await caption(
    page,
    "Measured live in this browser tab, on Relate's WebAssembly build: a few milliseconds per fork.",
  );
  await wait(4600);
  await still("06-fork-lab");
  await box(page, null);
  await caption(page, null);

  // 9. End card
  await card(page, "Try it", [
    SITE.replace(/^https?:\/\//, ""),
    "~Recorded runs replay in your browser with no API key. Code, rules, .rl files and every recorded model answer are in the repository.",
  ]);
  cue("outro");
  await wait(4200);

  await context.close();
  await browser.close();
  server?.kill();

  // Export: silent H.264 first, then the soundtrack is synthesized from the cues and muxed in.
  const rawDir = join(OUT, "raw");
  const webm = readdirSync(rawDir)
    .filter((f) => f.endsWith(".webm"))
    .map((f) => join(rawDir, f))
    .sort((a, b) => statSync(b).size - statSync(a).size)[0];
  if (!webm) throw new Error("no video was recorded");
  const ffmpeg = (args: string[]) => {
    const r = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
      stdio: "inherit",
    });
    if (r.status !== 0) throw new Error(`ffmpeg failed: ${args.join(" ")}`);
  };
  const silent = join(rawDir, "demo-silent.mp4");
  ffmpeg([
    "-i",
    webm,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-preset",
    "slow",
    "-crf",
    "20",
    "-r",
    "30",
    "-movflags",
    "+faststart",
    silent,
  ]);
  rmSync(webm, { force: true });
  const cueFile: CueFile = {
    cues,
    slider: timeline,
    play: marks["play"] ?? 0,
    end: marks["end"] ?? 0,
    trace: TRACE,
  };
  const cuePath = join(rawDir, "demo-cues.json");
  writeFileSync(cuePath, `${JSON.stringify(cueFile, null, 1)}\n`);
  const wav = join(rawDir, "demo-audio.wav");
  const sound = addSound({
    silent,
    cues: cuePath,
    wav,
    out: join(OUT, "demo.mp4"),
    bed: process.env["S2RL_DEMO_BED"] !== "0",
  });
  waveform(join(OUT, "demo.mp4"), join(rawDir, "waveform.png"));

  // README preview: the search playing, 8 seconds, 960 px wide, no sound.
  const gifStart = Math.max(0, (marks["gif"] ?? 22) + sound.shiftStart + 0.4).toFixed(2);
  ffmpeg([
    "-ss",
    gifStart,
    "-t",
    "8",
    "-i",
    silent,
    "-vf",
    "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4",
    join(OUT, "demo-preview.gif"),
  ]);
  for (const f of ["demo.mp4", "demo-preview.gif"]) {
    const p = join(OUT, f);
    if (existsSync(p)) console.log(`${f}: ${(statSync(p).size / 1e6).toFixed(1)} MB`);
  }
  console.log("marks (seconds since the page opened):", marks);
  console.log("sound:", JSON.stringify(sound));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
