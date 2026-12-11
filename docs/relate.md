# How SYSTEM2-RL uses Relate

[Relate](https://relatedb.ai) is an embedded graph database that speaks Cypher. It runs inside the process, so a throwaway world costs microseconds to open and nothing to deploy. This project uses it in five places.

| Use | Graph | Where |
|---|---|---|
| The world | blocks, services, tickets as nodes; state and goal as relationships | `packages/domains/src/*` |
| The rules | Cypher queries that return one row per violation | the `pre` and `invariants` of each domain |
| Forks | one `:memory:` database (or a rolled-back transaction) per candidate move | `packages/engine/src/runtime.ts` |
| The skill graph | `(:State)-[:STEP]->(:State)` with rename-invariant keys | `packages/engine/src/skills.ts` |
| The record | runs, search trees, rejections and the rules behind them | `examples/relate/traces.rl` |

## A world and its rules

Blocks World with three blocks, as Relate stores it:

```cypher
(:Block {key: 'B'})-[:ON]->(:Block {key: 'A'})-[:ON]->(:Table {key: 'table'})
(:Block {key: 'C'})-[:ON]->(:Table {key: 'table'})
(:Block {key: 'A'})-[:GOAL_ON]->(:Block {key: 'B'})    // goal facts live in the graph too
```

A rule returns no rows when it holds. This precondition rejects moving a block with something on top of it:

```cypher
MATCH (x:Block)-[:ON]->(b:Block {key: $block})
RETURN x.key + ' is on top of ' + b.key AS violation
```

The returned row ("B is on top of A") is exactly what the rejection slip shows, and what the model is told on a retry. Policies are the same kind of query. The support desk refuses refunds over $200 without approval:

```cypher
MATCH (o:Order)-[:REFUNDED_TO]->()
WHERE o.amount > 200 AND NOT EXISTS { (:Manager)-[:APPROVED]->(o) }
RETURN 'refunding $' + toString(o.amount) + ' on ' + o.key + ' without manager approval' AS violation
```

Every rule of every world is on the site's Rules page and in the domain source files.

## Querying the exported stores

`pnpm s2rl --backend native export` writes the benchmark as Relate stores in `examples/relate/`. They are committed, so you can query them right after cloning.

Install the Relate CLI (`curl -sSfL https://relatedb.ai/install.sh | bash`) or the Python package (`pip install relate-db`), then:

**Which rules did the 4B model break when it planned alone?**

```bash
relate -d examples/relate/traces.rl "
MATCH (:Run {setup: 'slm-solo-fast'})-[:ANSWERED]->(:Plan)-[:BROKE]->(r:Rule)
RETURN r.id AS rule, r.kind AS kind, count(*) AS plans ORDER BY plans DESC"
```

**What did Relate cut while the same model searched, and by which rule?**

```bash
relate -d examples/relate/traces.rl "
MATCH (:Run {setup: 'slm-frontier'})<-[:IN]-(:SearchNode)-[:CUT]->(:Rejection)-[:BY]->(r:Rule)
RETURN r.id AS rule, r.text AS text, count(*) AS cut ORDER BY cut DESC LIMIT 10"
```

**The winning line for one task:**

```bash
relate -d examples/relate/traces.rl "
MATCH (:Run {setup: 'slm-frontier', problem: 'blocks-L6-03'})<-[:IN]-(n:SearchNode {onPath: true})
RETURN n.depth AS step, n.move AS move ORDER BY step"
```

**Every setup on the same task:**

```bash
relate -d examples/relate/traces.rl "
MATCH (r:Run {problem: 'desk-L3-03'})
RETURN r.label AS setup, r.solved AS solved, r.calls AS model_calls ORDER BY solved DESC, model_calls"
```

**The skill graph, by world:**

```bash
relate -d examples/relate/skills.rl "
MATCH (s:State) RETURN s.domain AS world, count(*) AS states,
  sum(CASE WHEN s.goal THEN 1 ELSE 0 END) AS goal_states ORDER BY states DESC"
```

**Run a rule by hand on a stored world:**

```bash
relate -d examples/relate/worlds/blocks-L6-03.rl "
MATCH (x:Block)-[:ON]->(b:Block {key: 'A'}) RETURN x.key + ' is on top of ' + b.key AS violation"
```

The same queries work from Python:

```python
import relate
db = relate.connect("examples/relate/traces.rl")
for row in db.execute("MATCH (r:Rule) RETURN r.domain, r.id, r.text ORDER BY r.domain, r.id"):
    print(dict(row))
```

## The stores

| File | Contents |
|---|---|
| `traces.rl` | `(:Run)` per setup and task with outcome and token counts; `(:Plan)-[:BROKE]->(:Rule)` for plans written by models alone; `(:SearchNode)-[:MOVE]->(:SearchNode)` trees; `(:SearchNode)-[:CUT]->(:Rejection)-[:BY]->(:Rule)` for every rejected move; `(:Rule)` nodes carry the sentence and the Cypher |
| `skills.rl` | the skill graph learned from every verified solution in the runs |
| `worlds/*.rl` | the start world of four showcase tasks |

## Relate details we depend on

- Dynamic labels and relationship types (`CREATE (x:$(n.labels))`) load a whole world in one statement.
- Subquery expressions (`EXISTS {}`, `COUNT {}`) keep rules short.
- `SHORTEST 1 (s)-[:STEP]->{1,450}(g:State {goal: true})` finds a stored solution in one query. Explicit path bounds are capped at 500 hops by default.
- The WebAssembly build has no transactions, so forks there restore the parts of the world a move can change (each domain declares them).
- The Node client 1.4.0 does not close stores; `packages/relate/src/native.ts` calls `relate_database_close` itself so `.rl` files can be reopened.

More gotchas: `.kiro/skills/relate-cypher/SKILL.md`.
