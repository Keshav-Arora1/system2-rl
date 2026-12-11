/**
 * WebAssembly backend. Works in Node and in browsers, needs no native
 * library, and is the default. Each `RelateDb` is an independent `:memory:`
 * database inside one shared WebAssembly instance.
 *
 * Limits of this build (from the Relate WASM spec): memory-only outside the
 * browser, no explicit transactions, single-threaded. A Rust panic "traps"
 * the instance; after that every database in this realm is unusable, so the
 * caller must restart the worker (or process).
 */
import * as relateWasm from "@relate/relate-wasm";
import {
  CypherError,
  type EngineInfo,
  type GraphDb,
  type GraphEngine,
  type MutationStats,
  type Params,
  type QueryResult,
} from "./types.ts";

interface WireEnvelope {
  columns?: string[];
  rows?: Record<string, unknown>[];
  stats?: Partial<Record<string, number>>;
  elapsed_ms?: number;
  error: string | null;
}

/** Raw WebAssembly bytes (BufferSource in DOM terms, spelled out so Node-only packages type-check). */
export type Bytes = ArrayBuffer | ArrayBufferView;

let initialized = false;

/** True once the WebAssembly module is instantiated in this realm. */
export function isWasmReady(): boolean {
  return initialized;
}

/** Instantiate from bytes, synchronously (Node, workers). Safe to call twice. */
export function initWasmSync(bytes: Bytes): void {
  if (initialized) return;
  relateWasm.initSync({ module: bytes });
  initialized = true;
}

/** Instantiate from a URL, Response or bytes (browsers). Safe to call twice. */
export async function initWasm(source: string | URL | Response | Bytes): Promise<void> {
  if (initialized) return;
  await relateWasm.default({ module_or_path: source });
  initialized = true;
}

/** Thrown when the WebAssembly instance trapped and can no longer be used. */
export class WasmTrapError extends Error {
  constructor(cause: unknown) {
    super(
      "Relate's WebAssembly instance trapped and is no longer usable. Restart the worker or process.",
      { cause },
    );
    this.name = "WasmTrapError";
  }
}

function looksLikeTrap(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === "RuntimeError" ||
    /unreachable|Maximum call stack|too much recursion|recursive use of an object/i.test(
      err.message,
    )
  );
}

export function mapWireStats(stats: Partial<Record<string, number>> | undefined): MutationStats {
  return {
    nodesCreated: stats?.["nodes_created"] ?? 0,
    nodesDeleted: stats?.["nodes_deleted"] ?? 0,
    relationshipsCreated: stats?.["relationships_created"] ?? 0,
    relationshipsDeleted: stats?.["relationships_deleted"] ?? 0,
    propertiesSet: stats?.["properties_set"] ?? 0,
  };
}

class WasmDb implements GraphDb {
  readonly backend = "wasm" as const;
  readonly supportsTransactions = false;
  #db: relateWasm.RelateDb | null;

  constructor() {
    this.#db = new relateWasm.RelateDb();
  }

  run<Row extends Record<string, unknown> = Record<string, unknown>>(
    cypher: string,
    params?: Params,
  ): QueryResult<Row> {
    const db = this.#live();
    let raw: string;
    try {
      raw = db.execute(cypher, params === undefined ? null : JSON.stringify(params));
    } catch (err) {
      if (looksLikeTrap(err)) throw new WasmTrapError(err);
      throw err;
    }
    const env = JSON.parse(raw) as WireEnvelope;
    if (env.error) throw new CypherError(env.error, cypher);
    return {
      columns: env.columns ?? [],
      rows: (env.rows ?? []) as Row[],
      stats: mapWireStats(env.stats),
      elapsedMs: env.elapsed_ms ?? 0,
    };
  }

  begin(): void {
    throw new Error(
      "The WebAssembly backend has no explicit transactions; fork the world instead.",
    );
  }

  commit(): void {
    this.begin();
  }

  rollback(): void {
    this.begin();
  }

  reset(): void {
    this.#live().reset();
  }

  close(): void {
    this.#db?.free();
    this.#db = null;
  }

  #live(): relateWasm.RelateDb {
    if (!this.#db) throw new Error("This database handle is closed.");
    return this.#db;
  }
}

export function createWasmEngine(relateVersion: string, note?: string): GraphEngine {
  if (!initialized) {
    throw new Error("Call initWasmSync() or initWasm() before creating the WebAssembly engine.");
  }
  const info: EngineInfo =
    note === undefined
      ? { backend: "wasm", relateVersion }
      : { backend: "wasm", relateVersion, note };
  return {
    info,
    canOpenFiles: false,
    openMemory: () => new WasmDb(),
    openFile: (path: string) => {
      throw new Error(
        `Cannot open "${path}": the WebAssembly build of Relate is memory-only outside the browser. ` +
          "Install a native library (see RELATE_LIB in .env.example) to use .rl files.",
      );
    },
  };
}
