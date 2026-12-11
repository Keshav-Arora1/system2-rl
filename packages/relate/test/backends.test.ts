import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CypherError } from "../src/index.ts";
import { loadEngine, loadNative } from "../src/node.ts";

const native = loadNative();

describe("WebAssembly backend", () => {
  const engine = loadEngine("wasm");

  it("runs Cypher with parameters", () => {
    const db = engine.openMemory();
    const r = db.run<{ s: number }>("RETURN $a + $b AS s", { a: 2, b: 3 });
    expect(r.rows).toEqual([{ s: 5 }]);
    db.close();
  });

  it("keeps databases independent", () => {
    const a = engine.openMemory();
    const b = engine.openMemory();
    a.run("CREATE (:Thing {key: 'x'})");
    expect(a.run<{ c: number }>("MATCH (n) RETURN count(n) AS c").rows[0]?.c).toBe(1);
    expect(b.run<{ c: number }>("MATCH (n) RETURN count(n) AS c").rows[0]?.c).toBe(0);
    a.reset();
    expect(a.run<{ c: number }>("MATCH (n) RETURN count(n) AS c").rows[0]?.c).toBe(0);
  });

  it("reports mutation stats", () => {
    const db = engine.openMemory();
    const r = db.run("CREATE (:A)-[:R]->(:B)");
    expect(r.stats.nodesCreated).toBe(2);
    expect(r.stats.relationshipsCreated).toBe(1);
  });

  it("throws CypherError with the statement attached", () => {
    const db = engine.openMemory();
    expect(() => db.run("MATCH (n RETURN n")).toThrow(CypherError);
    try {
      db.run("RETURN 1/0 AS x");
    } catch (err) {
      expect(err).toBeInstanceOf(CypherError);
      expect((err as CypherError).query).toBe("RETURN 1/0 AS x");
    }
  });

  it("refuses transactions and files with a clear message", () => {
    const db = engine.openMemory();
    expect(db.supportsTransactions).toBe(false);
    expect(() => db.begin()).toThrow(/no explicit transactions/);
    expect(engine.canOpenFiles).toBe(false);
    expect(() => engine.openFile("x.rl")).toThrow(/memory-only/);
  });
});

describe.runIf(native.ok)("native backend", () => {
  // Resolved lazily: vitest still runs this callback when the suite is skipped.
  const engine = native.ok ? loadEngine("native") : loadEngine("wasm");

  it("loads and reports itself", () => {
    expect(engine.info.backend).toBe("native");
    expect(engine.canOpenFiles).toBe(true);
  });

  it("rolls back speculative writes", () => {
    const db = engine.openMemory();
    db.run("CREATE (:Keep {key: 'k'})");
    db.begin();
    db.run("CREATE (:Gone {key: 'g'})");
    expect(db.run<{ c: number }>("MATCH (n) RETURN count(n) AS c").rows[0]?.c).toBe(2);
    db.rollback();
    expect(db.run<{ c: number }>("MATCH (n) RETURN count(n) AS c").rows[0]?.c).toBe(1);
  });

  it("persists a .rl file across opens", () => {
    const dir = mkdtempSync(join(tmpdir(), "s2rl-"));
    const path = join(dir, "skills.rl");
    try {
      const db = engine.openFile(path);
      db.run("CREATE (:State {key: 's1', goal: true})");
      db.close();
      expect(existsSync(path)).toBe(true);
      const again = engine.openFile(path);
      expect(again.run<{ k: string }>("MATCH (s:State) RETURN s.key AS k").rows).toEqual([
        { k: "s1" },
      ]);
      again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("converts 64-bit integers to plain numbers when safe", () => {
    const db = engine.openMemory();
    const row = db.run<{ n: unknown; big: unknown }>("RETURN 42 AS n, 9007199254740993 AS big")
      .rows[0];
    expect(row?.n).toBe(42);
    expect(row?.big).toBe("9007199254740993");
  });
});
