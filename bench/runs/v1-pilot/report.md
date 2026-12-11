# Benchmark run `v1-pilot`

173 results. Generated 2026-11-30T18:02:49.154Z. Costs are Groq list prices; on the free tier the bill is $0.

Solve rates come with 95% Wilson intervals. With small samples, overlapping intervals mean the difference is not established.

## blocks

| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |
|---|---|---|---|---|---|---|---|
| gpt-oss-20b + Relate lookahead | 4/4 (100%) | 51%–100% | $0.0023 | $0.0023 | 8.5 | 6946 | 5.0 (4.8) |
| gpt-oss-120b + Relate lookahead | 1/1 (100%) | 21%–100% | $0.0015 | $0.0015 | 4.0 | 2043 | 3.0 (3.0) |
| Qwen3.8-27B thinking (high), alone | 25/25 (100%) | 87%–100% | $0.011 | $0.011 | 1.0 | 2728 | 10.9 (10.3) |
| Qwen3.8-27B thinking (default effort), alone | 20/25 (80%) | 61%–91% | $0.0091 | $0.011 | 1.0 | 2197 | 11.9 (10.3) |
| gpt-oss-120b, alone | 5/6 (83%) | 44%–97% | $0.0021 | $0.0026 | 1.0 | 3493 | 13.6 (13.5) |
| No model: random legal moves + Relate lookahead | 4/25 (16%) | 6%–35% | $0.0000 | $0.0000 | 0.0 | 0 | 10.5 (10.3) |
| No model: every legal move, heuristic beam | 4/25 (16%) | 6%–35% | $0.0000 | $0.0000 | 0.0 | 0 | 7.3 (10.3) |

By level:

| Setup | L2 | L3 | L4 | L5 | L6 |
|---|---|---|---|---|---|
| gpt-oss-20b + Relate lookahead | 2/2 | 2/2 | – | – | – |
| gpt-oss-120b + Relate lookahead | 1/1 | – | – | – | – |
| Qwen3.8-27B thinking (high), alone | 5/5 | 5/5 | 5/5 | 5/5 | 5/5 |
| Qwen3.8-27B thinking (default effort), alone | 3/5 | 5/5 | 3/5 | 5/5 | 4/5 |
| gpt-oss-120b, alone | – | – | 2/2 | 1/2 | 2/2 |
| No model: random legal moves + Relate lookahead | 4/5 | 0/5 | 0/5 | 0/5 | 0/5 |
| No model: every legal move, heuristic beam | 4/5 | 0/5 | 0/5 | 0/5 | 0/5 |

## desk

| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |
|---|---|---|---|---|---|---|---|
| Qwen3.8-27B thinking (high), alone | 8/8 (100%) | 68%–100% | $0.0058 | $0.0058 | 1.0 | 1312 | 14.0 (14.0) |
| No model: random legal moves + Relate lookahead | 6/8 (75%) | 41%–93% | $0.0000 | $0.0000 | 0.0 | 0 | 11.3 (14.0) |
| No model: every legal move, heuristic beam | 6/8 (75%) | 41%–93% | $0.0000 | $0.0000 | 0.0 | 0 | 11.3 (14.0) |

By level:

| Setup | L1 | L2 | L3 | L4 |
|---|---|---|---|---|
| Qwen3.8-27B thinking (high), alone | 2/2 | 2/2 | 2/2 | 2/2 |
| No model: random legal moves + Relate lookahead | 2/2 | 2/2 | 2/2 | 0/2 |
| No model: every legal move, heuristic beam | 2/2 | 2/2 | 2/2 | 0/2 |

## hanoi

| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |
|---|---|---|---|---|---|---|---|
| Qwen3.8-27B thinking (high), alone | 6/6 (100%) | 61%–100% | $0.012 | $0.012 | 1.0 | 2972 | 17.7 (17.7) |
| No model: random legal moves + Relate lookahead | 3/8 (38%) | 14%–69% | $0.0000 | $0.0000 | 0.0 | 0 | 9.7 (29.0) |
| No model: every legal move, heuristic beam | 3/8 (38%) | 14%–69% | $0.0000 | $0.0000 | 0.0 | 0 | 12.3 (29.0) |

By level:

| Setup | L1 | L2 | L3 | L4 |
|---|---|---|---|---|
| Qwen3.8-27B thinking (high), alone | 2/2 | 2/2 | 2/2 | – |
| No model: random legal moves + Relate lookahead | 2/2 | 1/2 | 0/2 | 0/2 |
| No model: every legal move, heuristic beam | 2/2 | 1/2 | 0/2 | 0/2 |

## migrate

| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |
|---|---|---|---|---|---|---|---|
| No model: random legal moves + Relate lookahead | 8/8 (100%) | 68%–100% | $0.0000 | $0.0000 | 0.0 | 0 | 7.8 (7.8) |
| No model: every legal move, heuristic beam | 8/8 (100%) | 68%–100% | $0.0000 | $0.0000 | 0.0 | 0 | 7.9 (7.8) |

By level:

| Setup | L2 | L3 | L4 | L5 |
|---|---|---|---|---|
| No model: random legal moves + Relate lookahead | 2/2 | 2/2 | 2/2 | 2/2 |
| No model: every legal move, heuristic beam | 2/2 | 2/2 | 2/2 | 2/2 |
