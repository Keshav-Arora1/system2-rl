# SYSTEM2-RL

A small language model proposes moves. [Relate](https://relatedb.ai), an embedded graph database, tries each move in a throwaway in-memory copy of the world and checks it against rules written in Cypher. A lookahead search keeps the moves that survive, and every solved path goes into a skill graph in Relate, so a repeat of the task, even with every object renamed, is solved with zero model calls.

![The 4B model searching with Relate: kept moves in green, moves cut for repeating a state already reached in red](media/demo-preview.gif)

Video (75 seconds, 1080p, with sound): [media/demo.mp4](media/demo.mp4). Every number in it comes from a recorded run.

> **Pinned Versions (Verified):** Browser WASM and Node runner pin **`@relate/relate-wasm@1.4.0`** and **`@relate/relate@1.4.0`** (`pnpm-lock.yaml`). Runtime tested on **Node `22.21.1`** (`engines: >=22.12`) with **`pnpm@12.23.0`**; `.rl` store inspection tested against **`Relate 1.4.0`**. Wait-free **BYOK** works both in the **Live** tab (optional `nvapi-…` / `gsk_…` password box stored only in `sessionStorage`) and CLI (`.env`), while **Watch / Benchmark / Rules / Memory / Fork lab** and `bench run --replay` run with **zero API keys**.

## Results

Suite v2: 118 frozen tasks in four worlds. The small model is Nemotron 3.5 Bolt E4B (about 4B parameters) on NVIDIA NIM. "Alone" means the model writes the whole plan in one answer and Relate judges it move by move. "+ Relate" means the model picks each next move from moves Relate has already checked.

| Setup | Solved | 95% interval | Model calls per task | Tokens per task |
|---|---|---|---|---|
| **Bolt E4B + Relate** (thinking off, 256 tokens per call) | **98/118 (83%)** | 75% to 89% | 10.2 | 10,078 |
| Bolt E4B alone (thinking on, up to 8,192 tokens) | 76/118 (64%) | 55% to 72% | 1.0 | 3,163 |
| Bolt E4B alone (thinking off) | 15/118 (13%) | 8% to 20% | 1.0 | 672 |
| Lightning 30B-A3B + Relate | 100/118 (85%) | 77% to 90% | 9.5 | 8,819 |
| Lightning 30B-A3B alone (thinking on) | 49/118 (42%) | 33% to 51% | 1.0 | 7,055 |
| No model: every legal move, ranked by a hand-written estimate | 95/118 (81%) | 72% to 87% | 0 | 0 |
| No model: every legal move, ranked by goal facts only | 90/118 (76%) | 68% to 83% | 0 | 0 |
| No model: 4 random legal moves per step | 81/118 (69%) | 60% to 76% | 0 | 0 |

By world:

| Setup | Blocks World | Support desk | Migration | Tower of Hanoi |
|---|---|---|---|---|
| Bolt E4B + Relate | 25/30 | 36/36 | 24/24 | 13/28 |
| Bolt E4B alone (thinking on) | 18/30 | 33/36 | 15/24 | 10/28 |
| Bolt E4B alone (thinking off) | 0/30 | 13/36 | 1/24 | 1/28 |
| Lightning 30B-A3B + Relate | 27/30 | 36/36 | 24/24 | 13/28 |
| Lightning 30B-A3B alone | 6/30 | 31/36 | 1/24 | 11/28 |
| No model, hand-written estimate | 26/30 | 36/36 | 24/24 | 9/28 |
| No model, goal facts only | 13/30 | 36/36 | 24/24 | 17/28 |
| No model, random legal moves | 10/30 | 36/36 | 24/24 | 11/28 |

### What the numbers say

- **Relate's checks make the small model reliable.** The same 4B model goes from 76 to 98 of 118, using short answers with thinking off. Without Relate and with thinking off, it solves 15.
- **Most of the gain comes from Relate's checked search, not from the model's choices.** The same search with no model at all solves 95 of 118 when it has a hand-written estimate of moves left, and 90 with only the goal to go on. The 4B model with Relate (75% to 89%) and the best no-model search (72% to 87%) are within each other's intervals.
- **Checking matters more than model size here.** The 30B-A3B model alone solves fewer tasks than the 4B model alone (49 against 76; many of its answers had no readable plan). With Relate, both reach 98 to 100.
- **Where the model adds nothing:** in Migration, search alone solves all 24 tasks. In Tower of Hanoi, no state has more than four legal moves, so the model is never asked; those numbers are the search alone. No model setup solves Hanoi with 5 or 6 disks within the budget; the goal-facts control solves one 5-disk task, which appears three times in the suite (Hanoi has 28 tasks but only 16 distinct ones).
- **Unfinished:** a run of the 4B model + Relate with goal facts only (no hand-written estimate) stopped at 19 of 30 Blocks World tasks when NVIDIA's free endpoint throttled us to about 5 requests per minute per key. It solved 14 of those 19; search alone solved 11 of the same 19. That is too few to draw a conclusion, so it is not on the site.
- **Not shown: beating a frontier model.** A pilot on an earlier, smaller suite (v1) ran Qwen3.8-27B with thinking set to high: alone, it solved all 25 Blocks World, 8 support-desk and 6 Hanoi tasks. The small-model setups here do not beat that.

Method, arms, statistics and limits: [docs/benchmark.md](docs/benchmark.md).

### Two recorded failures, and the same tasks with Relate

**Blocks World, 14 blocks (`blocks-L6-03`).** The 4B model alone, thinking on, planned the whole thing in one answer. Relate stopped it at step 6: `move(N, table)`, "You can only move a block that has nothing on top of it (E is on top of N)". With Relate checking every candidate, the same model solved it in 16 moves with 26 calls, thinking off.

**Support desk, 4 refund tickets (`desk-L4-05`).** Alone, the model's plan fails at step 8: `refund(o5)` would refund $910 on o5 without manager approval, which breaks the policy "Refunds over $200 need manager approval first." With Relate the refund only becomes a legal move after the approval, and all four tickets were resolved in 22 moves.

Both replays are on the site's Watch page, with the rule and the Cypher that rejected each move.

## How it works

```
  goal + current world
          |
          v
  +----------------+   K candidate moves    +--------------------------------------+
  |  4B model      +----------------------->+  Relate                              |
  |  (or no model) |                        |  1. preconditions in the parent world |
  +-------^--------+                        |  2. each survivor runs in its own     |
          |                                 |     fork (rolled-back transaction or  |
          |  only moves that passed,        |     restored :memory: copy)           |
          |  with what each leads to        |  3. invariants and policies in Cypher |
          +---------------------------------+  4. goal progress of each child       |
                                            +------------------+-------------------+
                                                               | solved path
                                                               v
                                            +--------------------------------------+
                                            |  Skill graph in Relate               |
                                            |  (:State)-[:STEP]->(:State), keyed   |
                                            |  up to renaming                      |
                                            +--------------------------------------+
```

1. The search takes the most promising open state and asks for moves. In the main setup ("one-step frontier"), Relate first enumerates and checks every legal move, and the model only picks which ones to try, by number. If one move reaches the goal, it is taken without asking the model.
2. A move that breaks a rule is cut with the rule's id, its sentence, and the row Relate returned (for example "E is on top of N"). No model tokens are spent on that decision.
3. When the goal holds, the plan is replayed once more through every rule and stored in the skill graph. States are keyed by a canonical form of the graph, so a copy of the task with different names finds the same states.

Forks are cheap because Relate runs in-process: about 2 ms per move tried on the native library and about 2.5 ms on WebAssembly, measured on Blocks World with 14 blocks (`pnpm s2rl fork-bench`). Five candidates take 15 to 26 ms because they run one after another. A malformed move is rejected in about 5 microseconds. Details: [docs/architecture.md](docs/architecture.md).

## How Relate is used

| Use | In Relate | Where |
|---|---|---|
| The world | blocks, services, tickets as nodes; state and goal as relationships | `packages/domains/src/*` |
| The rules | Cypher queries that return one row per violation | each domain's `pre` and `invariants` |
| Forks | a rolled-back transaction (native) or a restored `:memory:` database (WebAssembly) per candidate | `packages/engine/src/runtime.ts` |
| The skill graph | `(:State)-[:STEP]->(:State)`, solved with one `SHORTEST` query | `packages/engine/src/skills.ts` |
| The record | runs, search trees, rejections and the rules behind them | `examples/relate/traces.rl` |

A rule, as the support desk states it:

```cypher
MATCH (o:Order)-[:REFUNDED_TO]->()
WHERE o.amount > 200 AND NOT EXISTS { (:Manager)-[:APPROVED]->(o) }
RETURN 'refunding $' + toString(o.amount) + ' on ' + o.key + ' without manager approval' AS violation
```

### Explore the benchmark in Relate

The whole benchmark is exported as Relate stores in [`examples/relate/`](examples/relate/): `traces.rl` (1,372 runs, 15,170 search nodes, 3,850 rejected moves, each linked to the rule that rejected it), `skills.rl` (4,430 states and 4,808 verified moves from every solved task) and one start world per showcase task in `worlds/`.

Install the Relate CLI (`curl -sSfL https://relatedb.ai/install.sh | bash`) or the Python package (`pip install relate-db`), then:

```bash
# Which rules did the 4B model break when it planned alone, thinking off?
relate -d examples/relate/traces.rl "
MATCH (:Run {setup: 'slm-solo-fast'})-[:ANSWERED]->(:Plan)-[:BROKE]->(r:Rule)
RETURN r.id AS rule, r.kind AS kind, count(*) AS plans ORDER BY plans DESC"

# Every setup on the same task
relate -d examples/relate/traces.rl "
MATCH (r:Run {problem: 'desk-L4-05'}) RETURN r.label AS setup, r.solved AS solved, r.calls AS model_calls ORDER BY solved DESC"

# The winning line of one search
relate -d examples/relate/traces.rl "
MATCH (:Run {setup: 'slm-frontier', problem: 'blocks-L6-03'})<-[:IN]-(n:SearchNode {onPath: true})
RETURN n.depth AS step, n.move AS move ORDER BY step"

# Run a rule by hand on a stored world: is block A clear?
relate -d examples/relate/worlds/blocks-L6-03.rl "
MATCH (x:Block)-[:ON]->(b:Block {key: 'A'}) RETURN x.key + ' is on top of ' + b.key AS violation"
```

More queries and the full graph model: [docs/relate.md](docs/relate.md).

## Run it

Requirements: Node 22.12 or later and pnpm 12 (`corepack enable`). No API key is needed for anything in this section except the last part.

```bash
pnpm install
pnpm s2rl doctor            # backend, keys, model limits, fork speed on this machine
pnpm test                   # 141 unit and integration tests, against real Relate databases
```

**Replay the benchmark with no API key.** Every model answer is recorded in `bench/cassettes/`, so the results can be recomputed with no network:

```bash
pnpm s2rl bench run --suite v2 --run replay --setups slm-solo,slm-frontier --replay
pnpm s2rl bench report --run replay
```

Replaying all eight published setups on all 118 tasks with every API key removed reproduced all 944 results exactly.

**Solve one task with no model** (the search over Relate's legal moves alone):

```bash
pnpm s2rl solve --domain desk --level 2 --seed 7 --setup ctrl-heuristic
```

**Run the site locally** (recorded runs replay in the browser on Relate's WebAssembly build):

```bash
pnpm web:build && pnpm s2rl serve        # http://127.0.0.1:8787
pnpm test:e2e                            # 6 browser tests, including an accessibility scan
```

**With a free model key.** Copy `.env.example` to `.env` and add `NVIDIA_API_KEY` (free at [build.nvidia.com](https://build.nvidia.com)). Then:

```bash
pnpm s2rl solve --domain blocks --level 4 --seed 21 --setup slm-frontier
pnpm s2rl bench run --suite v2 --run mine --setups slm-solo,slm-frontier --limit 2
```

The client paces itself to each key's limits, rotates between two NIM keys if you give it both, and slows down on its own when a provider answers 429. Runs stop cleanly on a daily quota and continue where they stopped when rerun.

**Native Relate backend (optional).** The WebAssembly build works everywhere. The native library adds transactions and `.rl` files; its prebuilt Linux binary needs glibc 2.39 or later. On older systems, build it from source and point `RELATE_LIB` at it:

```bash
git clone https://github.com/relatedb/relate && cd relate
cargo build --release -p relate-ffi
export RELATE_LIB=$PWD/target/release/librelate_ffi.so
pnpm s2rl --backend native export       # rewrites examples/relate/*.rl from bench/runs
```

**Record the demo video:** `pnpm demo:record` (needs Playwright's Chromium and `ffmpeg`). The recorder logs every click, key press and page change, and the soundtrack is synthesized from those cues and from the search trace being played, in plain TypeScript with no samples ([apps/web/demo/audio.ts](apps/web/demo/audio.ts), [sound.ts](apps/web/demo/sound.ts)). `pnpm demo:sound` remixes the last recording without re-recording; `S2RL_DEMO_BED=0` drops the background tone and `S2RL_DEMO_GAIN=<dB>` moves the whole mix.

**Deploy:** the site and a rate-limited model proxy run as one Cloudflare Worker on the free plan. See [docs/deploy.md](docs/deploy.md).

## Repository

```
packages/relate    Relate adapter: one contract, WebAssembly and native backends
packages/engine    domain specs, forks and rule checks, search, skill graph, events
packages/domains   Blocks World, support desk, migration, Tower of Hanoi
packages/llm       providers (NIM, Groq, Google AI Studio), pacing, recorded answers, proposers
packages/bench     frozen suites, benchmark setups, resumable runner, reports
apps/cli           the s2rl command
apps/web           the web app (Watch, Benchmark, Rules, Memory, Fork lab, Live)
apps/worker        Cloudflare Worker: static site and model proxy
bench/             frozen suites, results, recorded model answers
examples/relate    the benchmark as Relate .rl stores
docs/              architecture, Relate usage, worlds, benchmark method, deployment
```

Adding a world is one file with its graph model, actions and Cypher rules; the shared tests then check it automatically. Walkthrough with a complete example: [docs/domains.md](docs/domains.md).

## Limitations

- The worlds are generated and small (up to 14 blocks, 8 services, 4 tickets). Real systems have more objects and messier rules.
- One trial per task and setup. Sampled answers vary; more trials would narrow the intervals.
- The frontier setup checks every legal move before asking the model. That is cheap with tens of moves per state; worlds with thousands would need a filter first.
- Rules only help where they can be written down. Open-ended tasks without checkable rules gain nothing from this.
- The skill graph helps repeats and renamed copies. A new task only reuses states it shares with tasks solved before.
- "RL" in the name refers to the search and the skill graph that grows across runs. The model's weights never change.

## Built with Kiro

The project was built in Kiro. `.kiro/steering/` holds the product, structure, tech, testing and UI rules that applied to every change, and `.kiro/skills/` holds the skills written for it: `anti-slop-ui`, `swe-grade-codebase`, `relate-cypher` (with the Relate gotchas we hit), `s2rl-domain-authoring` and `honest-benchmarking`. The visual system is in [DESIGN.md](DESIGN.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
