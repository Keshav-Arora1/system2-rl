/**
 * Native backend: `@relate/relate` (Rust engine over the C ABI via koffi).
 * Faster than WebAssembly, supports explicit transactions and durable `.rl`
 * files. It loads only when a compatible `librelate_ffi` is available: the
 * prebuilt Linux library needs glibc 2.39+, or point RELATE_LIB at a library
 * built from source.
 */
import { createRequire } from "node:module";
import type * as RelateNative from "@relate/relate";
import {
  CypherError,
  type GraphDb,
  type GraphEngine,
  type MutationStats,
  type Params,
  type QueryResult,
} from "./types.ts";

type NativeModule = typeof RelateNative;
type NativeDatabase = ReturnType<NativeModule["Database"]["open"]>;
type NativeConnection = ReturnType<NativeDatabase["connect"]>;

export type NativeLoad =
  { ok: true; mod: NativeModule; version: string } | { ok: false; reason: string };

let cached: NativeLoad | undefined;

/** Try to load the native client once; never throws. */
export function loadNative(): NativeLoad {
  if (cached) return cached;
  const require = createRequire(import.meta.url);
  try {
    const mod = require("@relate/relate") as NativeModule;
    let version = "unknown";
    try {
      const pkgPath = require.resolve("@relate/relate").replace(/index\.js$/, "package.json");
      version = (require(pkgPath) as { version: string }).version;
    } catch {
      // version is informational only
    }
    cached = { ok: true, mod, version };
  } catch (err) {
    const reason = err instanceof Error ? (err.message.split("\n")[0] ?? err.message) : String(err);
    cached = { ok: false, reason };
  }
  return cached;
}

type Closer = (dbHandle: unknown, connHandle: unknown) => void;
let closer: Closer | null | undefined;

/**
 * The Node client (1.4.0) declares `relate_database_close` but never exposes
 * it, so a store stays locked until the process exits. We bind the two
 * close functions ourselves through the client's own koffi instance and the
 * same library file, so `GraphDb.close()` really releases the store.
 */
function nativeCloser(): Closer | null {
  if (closer !== undefined) return closer;
  try {
    const require = createRequire(import.meta.url);
    const clientRequire = createRequire(require.resolve("@relate/relate"));
    const koffi = clientRequire("koffi") as {
      load(path: string): { func(signature: string): (...args: unknown[]) => number };
    };
    const libPath = process.env["RELATE_LIB"] ?? platformLibPath(clientRequire);
    if (!libPath) {
      closer = null;
      return closer;
    }
    const lib = koffi.load(libPath);
    const disconnect = lib.func("int relate_disconnect(void *conn)");
    const close = lib.func("int relate_database_close(void *db)");
    closer = (dbHandle, connHandle) => {
      if (connHandle) disconnect(connHandle);
      if (dbHandle) close(dbHandle);
    };
  } catch {
    closer = null;
  }
  return closer;
}

function platformLibPath(clientRequire: NodeJS.Require): string | null {
  const key = `${process.platform}-${process.arch}`;
  const file =
    process.platform === "win32"
      ? "relate_ffi.dll"
      : process.platform === "darwin"
        ? "librelate_ffi.dylib"
        : "librelate_ffi.so";
  try {
    const pkgJson = clientRequire.resolve(`@relate/relate-${key}/package.json`);
    return pkgJson.replace(/package\.json$/, `lib/${file}`);
  } catch {
    return null;
  }
}

function toNumber(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  if (Array.isArray(value)) return value.map(toNumber);
  if (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = toNumber(v);
    return out;
  }
  return value;
}

function mapStats(stats: Record<string, number>): MutationStats {
  return {
    nodesCreated: stats["nodes_created"] ?? 0,
    nodesDeleted: stats["nodes_deleted"] ?? 0,
    relationshipsCreated: stats["relationships_created"] ?? 0,
    relationshipsDeleted: stats["relationships_deleted"] ?? 0,
    propertiesSet: stats["properties_set"] ?? 0,
  };
}

class NativeDb implements GraphDb {
  readonly backend = "native" as const;
  readonly supportsTransactions = true;
  readonly #mod: NativeModule;
  readonly #path: string;
  #db: NativeDatabase | null;
  #conn: NativeConnection | null;

  constructor(mod: NativeModule, path: string) {
    this.#mod = mod;
    this.#path = path;
    this.#db = mod.Database.open(path);
    this.#conn = this.#db.connect();
  }

  run<Row extends Record<string, unknown> = Record<string, unknown>>(
    cypher: string,
    params?: Params,
  ): QueryResult<Row> {
    const conn = this.#live();
    try {
      const result = conn.query(cypher, params ?? {});
      return {
        columns: result.columns,
        rows: result.rows.map((row) => toNumber(row) as Row),
        stats: mapStats(result.stats as unknown as Record<string, number>),
        elapsedMs: result.consume().elapsedMs,
      };
    } catch (err) {
      const code = (err as { code?: string | null }).code ?? null;
      throw new CypherError(err instanceof Error ? err.message : String(err), cypher, code);
    }
  }

  begin(): void {
    this.#live().begin();
  }

  commit(): void {
    this.#live().commit();
  }

  rollback(): void {
    this.#live().rollback();
  }

  reset(): void {
    if (this.#path === ":memory:") {
      this.close();
      this.#db = this.#mod.Database.open(":memory:");
      this.#conn = this.#db.connect();
    } else {
      this.run("MATCH (n) DETACH DELETE n");
    }
  }

  close(): void {
    if (!this.#db) return;
    if (this.#path !== ":memory:") this.#db.checkpoint();
    const dbHandle = (this.#db as unknown as { handle?: unknown }).handle;
    const connHandle = (this.#conn as unknown as { handle?: unknown } | null)?.handle;
    nativeCloser()?.(dbHandle, connHandle);
    this.#conn = null;
    this.#db = null;
  }

  #live(): NativeConnection {
    if (!this.#conn) throw new Error("This database handle is closed.");
    return this.#conn;
  }
}

export function createNativeEngine(load: Extract<NativeLoad, { ok: true }>): GraphEngine {
  return {
    info: { backend: "native", relateVersion: load.version },
    canOpenFiles: true,
    openMemory: () => new NativeDb(load.mod, ":memory:"),
    openFile: (path: string) => new NativeDb(load.mod, path),
  };
}
