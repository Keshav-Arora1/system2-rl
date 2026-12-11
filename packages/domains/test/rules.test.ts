/** Domain-specific rule tests: each policy fires with its own id and a readable reason. */
import {
  createRng,
  WorldRuntime,
  type ActionCall,
  type Verdict,
  type WorldSnapshot,
} from "@s2rl/engine";
import { loadEngine } from "@s2rl/relate/node";
import { describe, expect, it } from "vitest";
import {
  buildDesk,
  buildMigrate,
  desk,
  hanoi,
  legalState,
  migrate,
  solveHanoi,
  type DeskInstance,
  type MigrateInstance,
} from "../src/index.ts";

const engine = loadEngine();

function ruleOf(v: Verdict | undefined): string {
  if (!v) return "none";
  if (v.ok) return "ok";
  return "ruleId" in v.reason ? v.reason.ruleId : v.reason.kind;
}

function walk(runtime: WorldRuntime, world: WorldSnapshot, calls: ActionCall[]): WorldSnapshot {
  let w = world;
  for (const c of calls) {
    const v = runtime.apply(w, c);
    if (!v.ok) throw new Error(`step ${JSON.stringify(c)} failed: ${JSON.stringify(v.reason)}`);
    w = v.child;
  }
  return w;
}

describe("migrate rules", () => {
  const runtime = new WorldRuntime(engine, migrate);
  const instance: MigrateInstance = {
    services: [
      {
        name: "auth",
        start: 1,
        target: 3,
        versions: [
          { n: 1, serves: [1], needs: {} },
          { n: 2, serves: [1, 2], needs: {}, cve: true },
          { n: 3, serves: [2, 3], needs: {} },
        ],
      },
      {
        name: "orders",
        start: 1,
        target: 2,
        versions: [
          { n: 1, serves: [1], needs: { auth: 1 } },
          { n: 2, serves: [1, 2], needs: { auth: 3 } },
        ],
      },
    ],
  };
  const world = buildMigrate(instance);

  it("blocks a deploy that would break a running caller", () => {
    // auth@3 stops serving auth/v1, which orders@1 needs.
    expect(
      ruleOf(
        runtime.apply(world, { action: "deploy", args: { service: "auth", version: "auth@3" } }),
      ),
    ).toBe("deps-satisfied");
  });

  it("enforces the CVE and rollback policies", () => {
    expect(
      ruleOf(
        runtime.apply(world, { action: "deploy", args: { service: "auth", version: "auth@2" } }),
      ),
    ).toBe("no-cve");
    expect(
      ruleOf(
        runtime.apply(world, { action: "deploy", args: { service: "auth", version: "orders@2" } }),
      ),
    ).toBe("version-of-service");
  });

  it("knows this instance is unsolvable (the bridge version has a CVE) and BFS agrees", () => {
    expect(migrate.reference?.(instance)).toBeNull();
  });

  it("plain-code legality matches the Cypher invariant on random states", () => {
    const rng = createRng(77);
    for (let i = 0; i < 6; i++) {
      const inst = migrate.generate(rng, 2);
      const state = inst.services.map((s) => (rng.pick(s.versions) as { n: number }).n);
      const w = buildMigrate({
        services: inst.services.map((s, j) => ({ ...s, start: state[j] as number })),
      });
      const db = engine.openMemory();
      // Check the invariant directly in Relate.
      const rows = new WorldRuntime(engine, migrate);
      const violation = rows.expand(w, [
        {
          action: "deploy",
          args: {
            service: inst.services[0]!.name,
            version: `${inst.services[0]!.name}@${state[0]}`,
          },
        },
      ]);
      db.close();
      // Redeploying the running version is a no-op: it passes exactly when the state itself is legal.
      expect(violation[0]?.ok ?? false).toBe(legalState(inst, state));
    }
  });
});

describe("desk policies", () => {
  const runtime = new WorldRuntime(engine, desk);
  const instance: DeskInstance = {
    approvalLimit: 200,
    customers: [
      { key: "c1", name: "Ana", consent: false },
      { key: "c2", name: "Ben", consent: true },
    ],
    orders: [
      { key: "o1", customer: "c1", amount: 640, status: "shipped", payment: "card-1" },
      { key: "o2", customer: "c2", amount: 60, status: "delivered", payment: "wallet-2" },
    ],
    tickets: [{ key: "t1", customer: "c1", order: "o1" }],
  };
  const start = buildDesk(instance);

  it("requires identity before opening orders", () => {
    expect(ruleOf(runtime.apply(start, { action: "lookup_order", args: { order: "o1" } }))).toBe(
      "identity-first",
    );
  });

  it("blocks a $640 refund without approval, after the shipment is cancelled", () => {
    const ready = walk(runtime, start, [
      { action: "verify_identity", args: { customer: "c1" } },
      { action: "lookup_order", args: { order: "o1" } },
    ]);
    expect(ruleOf(runtime.apply(ready, { action: "refund", args: { order: "o1" } }))).toBe(
      "refundable-status",
    );
    const cancelled = walk(runtime, ready, [{ action: "cancel_shipment", args: { order: "o1" } }]);
    const blocked = runtime.apply(cancelled, { action: "refund", args: { order: "o1" } });
    expect(ruleOf(blocked)).toBe("refund-needs-approval");
    if (!blocked.ok) expect(blocked.reason.kind).toBe("policy");
    const approved = walk(runtime, cancelled, [
      { action: "request_approval", args: { order: "o1" } },
    ]);
    expect(ruleOf(runtime.apply(approved, { action: "refund", args: { order: "o1" } }))).toBe("ok");
  });

  it("guards email and closing", () => {
    expect(
      ruleOf(
        runtime.apply(start, {
          action: "send_email",
          args: { customer: "c1", template: "newsletter" },
        }),
      ),
    ).toBe("marketing-consent");
    expect(
      ruleOf(
        runtime.apply(start, {
          action: "send_email",
          args: { customer: "c1", template: "refund_confirmation" },
        }),
      ),
    ).toBe("confirm-real-refund");
    expect(ruleOf(runtime.apply(start, { action: "close_ticket", args: { ticket: "t1" } }))).toBe(
      "notify-before-close",
    );
    expect(
      ruleOf(runtime.apply(start, { action: "verify_identity", args: { customer: "c2" } })),
    ).toBe("has-open-ticket");
  });
});

describe("hanoi rules", () => {
  const runtime = new WorldRuntime(engine, hanoi);
  const instance = { disks: 3, pegs: ["A", "B", "C"], from: "A", to: "C" };
  const start = hanoi.build(instance);

  it("never puts a larger disk on a smaller one", () => {
    const afterSmall = walk(runtime, start, [{ action: "move", args: { from: "A", to: "B" } }]);
    expect(
      ruleOf(runtime.apply(afterSmall, { action: "move", args: { from: "A", to: "B" } })),
    ).toBe("smaller-on-larger");
    expect(ruleOf(runtime.apply(start, { action: "move", args: { from: "B", to: "C" } }))).toBe(
      "peg-has-a-disk",
    );
    expect(ruleOf(runtime.apply(start, { action: "move", args: { from: "A", to: "A" } }))).toBe(
      "different-pegs",
    );
  });

  it("the recursive solution has 2^n - 1 moves and solves it", () => {
    const plan = solveHanoi(4, "A", "C", "B");
    expect(plan).toHaveLength(15);
    const replay = runtime.replay(hanoi.build({ ...instance, disks: 4 }), plan);
    expect(replay.solved).toBe(true);
    expect(hanoi.renderState(replay.final)).toBe(
      "Pegs (bottom to top, numbers are disk sizes): A: []  B: []  C: [4 3 2 1]",
    );
  });
});
