/**
 * Node.js entry point. `loadEngine()` picks the fastest backend that works on
 * this machine: native when its library loads, otherwise WebAssembly. Both
 * expose the same `GraphEngine` contract, so callers never branch on it.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createNativeEngine, loadNative } from "./native.ts";
import type { GraphEngine } from "./types.ts";
import { createWasmEngine, initWasmSync } from "./wasm.ts";

export * from "./index.ts";
export { loadNative } from "./native.ts";

export type BackendChoice = "auto" | "wasm" | "native";

const engines = new Map<string, GraphEngine>();

function wasmPackageInfo(): { wasmPath: string; version: string } {
  const require = createRequire(import.meta.url);
  const wasmPath = require.resolve("@relate/relate-wasm/relate_bg.wasm");
  const pkg = JSON.parse(readFileSync(join(dirname(wasmPath), "package.json"), "utf8")) as {
    version: string;
  };
  return { wasmPath, version: pkg.version };
}

/** Resolve the backend from an explicit choice or the S2RL_RELATE_BACKEND env var. */
export function resolveBackendChoice(choice?: BackendChoice): BackendChoice {
  const fromEnv = process.env["S2RL_RELATE_BACKEND"];
  if (choice) return choice;
  if (fromEnv === "wasm" || fromEnv === "native" || fromEnv === "auto") return fromEnv;
  return "auto";
}

export function loadEngine(choice?: BackendChoice): GraphEngine {
  const wanted = resolveBackendChoice(choice);
  const hit = engines.get(wanted);
  if (hit) return hit;

  let note: string | undefined;
  if (wanted !== "wasm") {
    const native = loadNative();
    if (native.ok) {
      const engine = createNativeEngine(native);
      engines.set(wanted, engine);
      return engine;
    }
    if (wanted === "native") {
      throw new Error(`The native Relate backend did not load: ${native.reason}`);
    }
    note = `native backend unavailable (${native.reason}); using WebAssembly`;
  }

  const { wasmPath, version } = wasmPackageInfo();
  initWasmSync(readFileSync(wasmPath));
  const engine = createWasmEngine(version, note);
  engines.set(wanted, engine);
  return engine;
}
