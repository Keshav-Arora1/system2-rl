# Benchmark method

## Suite

Suite `v2` has 118 tasks: Blocks World (30, levels 2 to 6), support desk (36, levels 1 to 4), zero-downtime migration (24, levels 2 to 5) and Tower of Hanoi (28, levels 1 to 4). Each task is generated from a seed derived from the suite name, domain, level and index, and the files are frozen with SHA-256 hashes in `bench/suites/v2/manifest.json`.

```bash
pnpm s2rl bench verify --suite v2     # fails if any file was edited
```

## Setups

| Setup id | Model | How it works |
|---|---|---|
| `slm-frontier` | Nemotron 3.5 Bolt E4B, thinking off, 256 tokens per call | Relate checks every legal move first; the model picks which to try |
| `slm-solo` | same model, thinking on, up to 8,192 tokens | writes the whole plan in one answer; Relate judges it |
| `slm-solo-fast` | same model, thinking off, up to 2,048 tokens | same |
| `moe-frontier` | Nemotron 3.5 Lightning 30B-A3B, thinking off | same as `slm-frontier` |
| `moe-solo` | same model, thinking on | same as `slm-solo` |
| `ctrl-heuristic` | none | every legal move each step, ranked by the domain's hand-written estimate of moves left |
| `ctrl-goal` | none | every legal move each step, ranked by goal facts only |
| `ctrl-random` | none | 4 random legal moves each step |

All setups see the same rule sentences and the same state text. Search setups get up to 60 model calls (or expansions, for the controls), a beam of 2 and 4 candidates per step for the models. A plan written by a model alone counts only if every move passes every rule and the goal holds at the end. If an answer has no readable plan, the model gets one extra call to restate it as JSON, and that call is counted.

The run directory also holds two earlier controls (`heuristic`, `random-legal`) with a smaller budget of 40 expansions. They are left out of the site and the README because their budget differs from the model setups.

## Results

See the tables in the [README](../README.md#results). In short:

- The 4B model goes from 76 of 118 alone (thinking on) to 98 with Relate.
- The no-model controls solve 95 (hand-written estimate), 90 (goal facts only) and 81 (random legal moves). Most of the gain comes from Relate's checked search.
- In Migration, search alone solves every task. In Tower of Hanoi, no state has more than four legal moves, so the frontier setup never asks the model.
- A goal-facts-only run of the 4B model with Relate (`slm-frontier-goal`) is unfinished: 19 of 30 Blocks World tasks, 14 solved, against 11 for `ctrl-goal` on the same 19. Too few for a conclusion.
- No setup here was compared with a frontier model. The pilot on suite v1 (`bench/runs/v1-pilot`) ran Qwen3.8-27B with thinking on high; it solved all 25 Blocks World, 8 desk and 6 Hanoi tasks there.

## Statistics

Solve rates come with 95% Wilson score intervals. Cells have 24 to 36 tasks per world, so differences of a few tasks are not significant; the intervals show it.

## Cost

NVIDIA NIM's hosted endpoints used here publish no per-token price, so no dollar figures are reported for suite v2. Reports show model calls and tokens. Search setups use more tokens per task than one-shot answers because they make many small calls (about 10,000 tokens per task against about 3,200 for the 4B model alone with thinking on).

## Reproducing

Every model answer is recorded in `bench/cassettes/v2.jsonl`, keyed by a hash of the exact request. To recompute the results with no API key and no network:

```bash
pnpm s2rl bench run --suite v2 --run replay --setups slm-solo-fast,slm-solo,slm-frontier,moe-solo,moe-frontier --replay
pnpm s2rl bench run --suite v2 --run replay --setups ctrl-heuristic,ctrl-goal,ctrl-random
pnpm s2rl bench report --run replay
```

The search is deterministic given the recorded answers. Replaying the eight published setups on all 118 tasks with every key removed reproduced all 944 results exactly (2026-12-01).

Recordings are keyed by the exact request and by the task id. Before 2026-12-01 the task id was not part of the key, so two identical Hanoi tasks (see below) could share one recording, and a replay gave the 4B model alone 78 solved instead of the 76 it scored. Each of those tasks now has the answer it actually got, recorded under its id; this was matched by token counts and latency, and the replay above confirms it.

## Rate limits during the runs

NVIDIA NIM sends no rate-limit headers. Under load it started answering 429 at about 5 requests per minute per key. The client handles this by pacing each key with a token bucket that halves its rate on every 429 and earns it back one request per minute on each success, with a first-in-first-out queue so concurrent searches do not wake up together. Requests that get no answer within 90 seconds are retried.

## Known limitations

- One trial per task and setup.
- Tower of Hanoi has 28 tasks but only 16 distinct ones: with three pegs there are six start and target pairs per disk count, so some tasks repeat. Its intervals overstate how much was tested. Blocks World, desk and migration tasks are all distinct.
- Generated tasks, not tasks from real systems. The desk and migration worlds follow real procedures but are small.
- The frontier setup checks every legal move before asking the model. That is cheap here (tens of moves) but would need a filter in worlds with thousands of moves per state.
- In 1,198 frontier requests by the 4B model, none came back without a usable pick. The Lightning model had 10 such answers in 3,378 requests; the search retries once and then moves on.
