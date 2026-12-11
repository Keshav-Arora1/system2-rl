# Architecture

This page explains how a search runs, from a problem to a checked plan, and where each piece lives. Read [the README](../README.md) first for what the project is.

## The loop

```
             +-------------------------------------------------------------+
             |  Search (packages/engine/src/search)                        |
             |  keeps a beam of states, asks for moves, keeps the best     |
             +-------+------------------------------------------^----------+
                     | state, goal, what was cut here           | kept children
                     v                                          |
  +------------------------------+          +-------------------+------------------+
  |  Proposer                    |  moves   |  WorldRuntime (Relate)               |
  |  4B model, or a no-model     +--------->+  1. shape check (no database)        |
  |  control (random, all moves) |          |  2. preconditions in the parent      |
  +------------------------------+          |  3. fork, run the effect Cypher      |
                                            |  4. invariants and policies          |
                                            |  5. read child, goal, heuristic      |
                                            +-------------------+------------------+
                                                                | solved path
                                                                v
                                            +--------------------------------------+
                                            |  Skill graph (Relate)                |
                                            |  (:State)-[:STEP]->(:State), keyed   |
                                            |  up to renaming; repeats replay with |
                                            |  zero model calls                    |
                                            +--------------------------------------+
```

1. The search takes the best open state and asks the proposer for K moves.
2. `WorldRuntime.expand` judges every move. Bad shapes and failed preconditions are rejected in the parent world without making a fork. Each survivor runs in a fork, the invariants run there, and the child world comes back with its goal progress and heuristic.
3. The search records every rejection (with the rule id and the rows Relate returned) and keeps the best children.
4. When a child meets the goal, the plan is replayed once more through every rule and recorded in the skill graph.

Every step emits an event (`packages/engine/src/events.ts`). The CLI prints them, the web app animates them, the benchmark stores them, and `s2rl export` turns them into a Relate graph.

## Proposers

| Proposer | What the model sees | What it returns |
|---|---|---|
| `LlmProposer` | goal, state, moves already cut here and why | K moves in JSON; any of them may be illegal |
| `FrontierProposer` (the main small-model setup) | every legal move, each already run in a fork, with the goal facts and moves left it leads to | K numbers picked from that list |
| `RankProposer` | the legal moves, not evaluated | K numbers |
| `RandomProposer`, `LegalRandomProposer`, `ExhaustiveProposer` | nothing (no model) | random or all moves; these are the controls |

The frontier proposer is the "lossless one-step frontier": Relate does all the bookkeeping, and the small model only judges which next move looks best. If one move reaches the goal, it is taken without asking the model.

## Forks

A fork is an isolated copy of the parent world where one move is tried. How it is made depends on the backend:

| Mode | When | How |
|---|---|---|
| `transaction` | native backend | `begin`, run the move, read, `rollback` |
| `restore` | WebAssembly, domain declares `mutable` | run the move in the parent database, read, then delete and re-create only the mutable relationships and properties |
| `copy` | WebAssembly, no `mutable` | load the parent snapshot into a fresh pooled database |

All three give identical verdicts; `packages/domains/test/consistency.test.ts` proves it on random trajectories for every domain.

Measured on Blocks World with 14 blocks (`pnpm s2rl fork-bench`): about 2 ms per fork on native, about 2.5 ms on WebAssembly. Five candidates take 15 to 26 ms because they run one after another. A rejected move costs about 5 microseconds.

## Rename-invariant keys

`packages/engine/src/canonical.ts` computes a key that is equal for worlds that differ only in names: color refinement over the typed graph, then a bounded individualization search for ties (the scheme graph canonizers such as nauty use). Moves are stored with canonical positions (`#3`) instead of names, so a solution for blocks A, B, C replays on blocks X, Y, Z. Every replay is checked by the rules before it counts, so a rare key collision can never produce a wrong answer.

## Packages

| Package | Responsibility |
|---|---|
| `packages/relate` | one `GraphDb` contract; WebAssembly and native backends; closes native stores properly |
| `packages/engine` | types, snapshots, rule checking, forks, search strategies (beam, best-first, PUCT), skill graph, plan judging |
| `packages/domains` | the four worlds and the fork benchmark |
| `packages/llm` | providers (Groq, NVIDIA NIM, Google AI Studio), pacing and key rotation, cassettes, prompts, proposers, planner, the public proxy |
| `packages/bench` | frozen suites, benchmark arms, resumable parallel runner, reports and SVG charts |
| `apps/cli` | the `s2rl` command |
| `apps/web` | the React app; runs Relate as WebAssembly in the browser |
| `apps/worker` | the Cloudflare Worker: static site plus the model proxy |

Dependencies only point down the table, and the engine never imports a domain or a provider.

## Rate limits and reproducibility

- Each (model, key) pair has a limiter (`packages/llm/src/limiter.ts`). Callers wait in one first-in-first-out queue, and a token bucket releases them at the current rate. Hard caps from the provider's published limits apply on top: requests and tokens per minute and per day, output tokens per minute, requests in flight.
- The rate adapts: every 429 halves it and pauses the queue (for the server's "retry in" hint, or 1 s, 2 s, 4 s ... when there is none), and every success adds one request per minute back, up to the published limit. NVIDIA NIM sends no rate-limit headers, so this is how the client finds the real limit.
- With two NIM keys, each request goes to the key that can start soonest. Requests that get no answer within 90 seconds are retried.
- A daily quota stops the run cleanly; rerunning continues where it stopped.
- Every model answer is recorded in `bench/cassettes/<suite>.jsonl`, keyed by a hash of the exact request. `--replay` uses only recordings, so any result can be reproduced with no key and no network.
