# Benchmark run `ladder`

944 results. Generated 2026-11-30T18:02:48.326Z. Costs are Groq list prices; on the free tier the bill is $0.

Solve rates come with 95% Wilson intervals. With small samples, overlapping intervals mean the difference is not established.

## blocks

| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |
|---|---|---|---|---|---|---|---|
| Nemotron Bolt E4B + Relate one-step frontier | 25/30 (83%) | 66%–93% | $0.0000 | $0.0000 | 26.0 | 431 | 12.4 (10.9) |
| Nemotron Bolt E4B, alone (thinking on) | 18/30 (60%) | 42%–75% | $0.0000 | $0.0000 | 1.0 | 3218 | 9.9 (10.9) |
| Nemotron Bolt E4B, alone (thinking off) | 0/30 (0%) | 0%–11% | $0.0000 | n/a | 1.1 | 337 | n/a |
| Nemotron Lightning 30B-A3B + Relate one-step frontier | 27/30 (90%) | 74%–97% | $0.0000 | $0.0000 | 24.0 | 426 | 12.6 (10.9) |
| Nemotron Lightning 30B-A3B, alone (thinking on) | 6/30 (20%) | 10%–37% | $0.0000 | $0.0000 | 1.0 | 7736 | 5.7 (10.9) |
| No model: every legal move, best by heuristic | 26/30 (87%) | 70%–95% | $0.0000 | $0.0000 | 0.0 | 0 | 11.3 (10.9) |
| No model: every legal move, best by goal facts only | 13/30 (43%) | 27%–61% | $0.0000 | $0.0000 | 0.0 | 0 | 11.2 (10.9) |
| No model: 4 random legal moves per step | 10/30 (33%) | 19%–51% | $0.0000 | $0.0000 | 0.0 | 0 | 18.1 (10.9) |

By level:

| Setup | L2 | L3 | L4 | L5 | L6 |
|---|---|---|---|---|---|
| Nemotron Bolt E4B + Relate one-step frontier | 6/6 | 6/6 | 5/6 | 4/6 | 4/6 |
| Nemotron Bolt E4B, alone (thinking on) | 6/6 | 4/6 | 4/6 | 2/6 | 2/6 |
| Nemotron Bolt E4B, alone (thinking off) | 0/6 | 0/6 | 0/6 | 0/6 | 0/6 |
| Nemotron Lightning 30B-A3B + Relate one-step frontier | 6/6 | 5/6 | 6/6 | 5/6 | 5/6 |
| Nemotron Lightning 30B-A3B, alone (thinking on) | 3/6 | 2/6 | 1/6 | 0/6 | 0/6 |
| No model: every legal move, best by heuristic | 6/6 | 6/6 | 5/6 | 5/6 | 4/6 |
| No model: every legal move, best by goal facts only | 5/6 | 4/6 | 2/6 | 1/6 | 1/6 |
| No model: 4 random legal moves per step | 6/6 | 4/6 | 0/6 | 0/6 | 0/6 |

## desk

| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |
|---|---|---|---|---|---|---|---|
| Nemotron Bolt E4B + Relate one-step frontier | 36/36 (100%) | 90%–100% | $0.0000 | $0.0000 | 10.6 | 170 | 14.6 (14.4) |
| Nemotron Bolt E4B, alone (thinking on) | 33/36 (92%) | 78%–97% | $0.0000 | $0.0000 | 1.0 | 1289 | 13.6 (14.4) |
| Nemotron Bolt E4B, alone (thinking off) | 13/36 (36%) | 22%–52% | $0.0000 | $0.0000 | 1.0 | 209 | 11.1 (14.4) |
| Nemotron Lightning 30B-A3B + Relate one-step frontier | 36/36 (100%) | 90%–100% | $0.0000 | $0.0000 | 10.2 | 200 | 14.5 (14.4) |
| Nemotron Lightning 30B-A3B, alone (thinking on) | 31/36 (86%) | 71%–94% | $0.0000 | $0.0000 | 1.0 | 4797 | 13.3 (14.4) |
| No model: every legal move, best by heuristic | 36/36 (100%) | 90%–100% | $0.0000 | $0.0000 | 0.0 | 0 | 14.4 (14.4) |
| No model: every legal move, best by goal facts only | 36/36 (100%) | 90%–100% | $0.0000 | $0.0000 | 0.0 | 0 | 15.5 (14.4) |
| No model: 4 random legal moves per step | 36/36 (100%) | 90%–100% | $0.0000 | $0.0000 | 0.0 | 0 | 14.4 (14.4) |

By level:

| Setup | L1 | L2 | L3 | L4 |
|---|---|---|---|---|
| Nemotron Bolt E4B + Relate one-step frontier | 9/9 | 9/9 | 9/9 | 9/9 |
| Nemotron Bolt E4B, alone (thinking on) | 9/9 | 9/9 | 9/9 | 6/9 |
| Nemotron Bolt E4B, alone (thinking off) | 4/9 | 5/9 | 4/9 | 0/9 |
| Nemotron Lightning 30B-A3B + Relate one-step frontier | 9/9 | 9/9 | 9/9 | 9/9 |
| Nemotron Lightning 30B-A3B, alone (thinking on) | 9/9 | 9/9 | 7/9 | 6/9 |
| No model: every legal move, best by heuristic | 9/9 | 9/9 | 9/9 | 9/9 |
| No model: every legal move, best by goal facts only | 9/9 | 9/9 | 9/9 | 9/9 |
| No model: 4 random legal moves per step | 9/9 | 9/9 | 9/9 | 9/9 |

## hanoi

| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |
|---|---|---|---|---|---|---|---|
| Nemotron Bolt E4B + Relate one-step frontier | 13/28 (46%) | 30%–64% | $0.0000 | $0.0000 | 0.0 | 0 | 11.5 (29.0) |
| Nemotron Bolt E4B, alone (thinking on) | 10/28 (36%) | 21%–54% | $0.0000 | $0.0000 | 1.0 | 3385 | 9.4 (29.0) |
| Nemotron Bolt E4B, alone (thinking off) | 1/28 (4%) | 1%–18% | $0.0000 | $0.0000 | 1.0 | 83 | 7.0 (29.0) |
| Nemotron Lightning 30B-A3B + Relate one-step frontier | 13/28 (46%) | 30%–64% | $0.0000 | $0.0000 | 0.0 | 0 | 11.5 (29.0) |
| Nemotron Lightning 30B-A3B, alone (thinking on) | 11/28 (39%) | 24%–58% | $0.0000 | $0.0000 | 1.0 | 6547 | 9.9 (29.0) |
| No model: every legal move, best by heuristic | 9/28 (32%) | 18%–51% | $0.0000 | $0.0000 | 0.0 | 0 | 11.0 (29.0) |
| No model: every legal move, best by goal facts only | 17/28 (61%) | 42%–76% | $0.0000 | $0.0000 | 0.0 | 0 | 15.9 (29.0) |
| No model: 4 random legal moves per step | 11/28 (39%) | 24%–58% | $0.0000 | $0.0000 | 0.0 | 0 | 12.8 (29.0) |

By level:

| Setup | L1 | L2 | L3 | L4 |
|---|---|---|---|---|
| Nemotron Bolt E4B + Relate one-step frontier | 7/7 | 6/7 | 0/7 | 0/7 |
| Nemotron Bolt E4B, alone (thinking on) | 7/7 | 3/7 | 0/7 | 0/7 |
| Nemotron Bolt E4B, alone (thinking off) | 1/7 | 0/7 | 0/7 | 0/7 |
| Nemotron Lightning 30B-A3B + Relate one-step frontier | 7/7 | 6/7 | 0/7 | 0/7 |
| Nemotron Lightning 30B-A3B, alone (thinking on) | 7/7 | 4/7 | 0/7 | 0/7 |
| No model: every legal move, best by heuristic | 7/7 | 2/7 | 0/7 | 0/7 |
| No model: every legal move, best by goal facts only | 7/7 | 7/7 | 3/7 | 0/7 |
| No model: 4 random legal moves per step | 7/7 | 4/7 | 0/7 | 0/7 |

## migrate

| Setup | Solved | 95% CI | $/problem | $/solve | Calls | Out tokens | Plan (ref) |
|---|---|---|---|---|---|---|---|
| Nemotron Bolt E4B + Relate one-step frontier | 24/24 (100%) | 86%–100% | $0.0000 | $0.0000 | 1.5 | 23 | 8.8 (8.8) |
| Nemotron Bolt E4B, alone (thinking on) | 15/24 (63%) | 43%–79% | $0.0000 | $0.0000 | 1.0 | 3312 | 8.9 (8.8) |
| Nemotron Bolt E4B, alone (thinking off) | 1/24 (4%) | 1%–20% | $0.0000 | $0.0000 | 1.1 | 118 | 11.0 (8.8) |
| Nemotron Lightning 30B-A3B + Relate one-step frontier | 24/24 (100%) | 86%–100% | $0.0000 | $0.0000 | 1.4 | 24 | 8.8 (8.8) |
| Nemotron Lightning 30B-A3B, alone (thinking on) | 1/24 (4%) | 1%–20% | $0.0000 | $0.0000 | 1.0 | 7953 | 6.0 (8.8) |
| No model: every legal move, best by heuristic | 24/24 (100%) | 86%–100% | $0.0000 | $0.0000 | 0.0 | 0 | 8.8 (8.8) |
| No model: every legal move, best by goal facts only | 24/24 (100%) | 86%–100% | $0.0000 | $0.0000 | 0.0 | 0 | 8.8 (8.8) |
| No model: 4 random legal moves per step | 24/24 (100%) | 86%–100% | $0.0000 | $0.0000 | 0.0 | 0 | 8.9 (8.8) |

By level:

| Setup | L2 | L3 | L4 | L5 |
|---|---|---|---|---|
| Nemotron Bolt E4B + Relate one-step frontier | 6/6 | 6/6 | 6/6 | 6/6 |
| Nemotron Bolt E4B, alone (thinking on) | 5/6 | 5/6 | 2/6 | 3/6 |
| Nemotron Bolt E4B, alone (thinking off) | 0/6 | 1/6 | 0/6 | 0/6 |
| Nemotron Lightning 30B-A3B + Relate one-step frontier | 6/6 | 6/6 | 6/6 | 6/6 |
| Nemotron Lightning 30B-A3B, alone (thinking on) | 0/6 | 0/6 | 1/6 | 0/6 |
| No model: every legal move, best by heuristic | 6/6 | 6/6 | 6/6 | 6/6 |
| No model: every legal move, best by goal facts only | 6/6 | 6/6 | 6/6 | 6/6 |
| No model: 4 random legal moves per step | 6/6 | 6/6 | 6/6 | 6/6 |
