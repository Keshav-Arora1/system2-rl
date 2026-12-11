/**
 * The contract every Relate backend implements.
 *
 * Relate (https://relatedb.ai) is an embedded openCypher graph database. It
 * runs in-process, so every call here is synchronous: no network, no server.
 * That is what makes thousands of throwaway "world forks" cheap.
 */

/** A value that can be bound as a Cypher parameter or stored as a property. */
export type CypherScalar = string | number | boolean | null;
export type CypherValue = CypherScalar | CypherValue[] | { [key: string]: CypherValue };
export type Params = Record<string, CypherValue>;

/** Mutation counters reported by the engine for one statement. */
export interface MutationStats {
  nodesCreated: number;
  nodesDeleted: number;
  relationshipsCreated: number;
  relationshipsDeleted: number;
  propertiesSet: number;
}

export interface QueryResult<Row extends Record<string, unknown> = Record<string, unknown>> {
  columns: string[];
  rows: Row[];
  stats: MutationStats;
  /** Engine-reported statement time (parse + plan + run), in milliseconds. */
  elapsedMs: number;
}

export type Backend = "wasm" | "native";

/** One open database. A `:memory:` database disappears when it is closed. */
export interface GraphDb {
  readonly backend: Backend;
  /** True when begin/commit/rollback are available (native backend only). */
  readonly supportsTransactions: boolean;
  run<Row extends Record<string, unknown> = Record<string, unknown>>(
    cypher: string,
    params?: Params,
  ): QueryResult<Row>;
  begin(): void;
  commit(): void;
  rollback(): void;
  /** Drop every node and relationship, keeping the handle usable. */
  reset(): void;
  close(): void;
}

export interface EngineInfo {
  backend: Backend;
  /** Version of the Relate package that provides the engine. */
  relateVersion: string;
  /** Human-readable note, e.g. why the native backend was not used. */
  note?: string;
}

/** Opens databases. One engine per process (or per browser worker). */
export interface GraphEngine {
  readonly info: EngineInfo;
  openMemory(): GraphDb;
  /**
   * Open a durable store: a `.rl` file or a directory. Only the native
   * backend can write files; the WebAssembly build is memory-only outside
   * the browser.
   */
  openFile(path: string): GraphDb;
  readonly canOpenFiles: boolean;
}

/** A failed Cypher statement, with the statement attached for debugging. */
export class CypherError extends Error {
  readonly query: string;
  readonly code: string | null;
  constructor(message: string, query: string, code: string | null = null) {
    super(`${message}\n  in: ${oneLine(query)}`);
    this.name = "CypherError";
    this.query = query;
    this.code = code;
  }
}

export function oneLine(cypher: string, max = 160): string {
  const flat = cypher.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export const EMPTY_STATS: MutationStats = Object.freeze({
  nodesCreated: 0,
  nodesDeleted: 0,
  relationshipsCreated: 0,
  relationshipsDeleted: 0,
  propertiesSet: 0,
});
