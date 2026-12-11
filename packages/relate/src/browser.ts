/**
 * Browser entry point. The page (or a Web Worker) passes the URL of
 * `relate_bg.wasm`; with Vite that is `import url from "@relate/relate-wasm/relate_bg.wasm?url"`.
 */
import type { GraphEngine } from "./types.ts";
import { createWasmEngine, initWasm, type Bytes } from "./wasm.ts";

export * from "./index.ts";

/** The Relate WASM package version this adapter is tested against. */
export const RELATE_WASM_VERSION = "1.4.0";

let engine: GraphEngine | undefined;

export async function loadBrowserEngine(
  wasmSource: string | URL | Response | Bytes,
): Promise<GraphEngine> {
  if (engine) return engine;
  await initWasm(wasmSource);
  engine = createWasmEngine(RELATE_WASM_VERSION);
  return engine;
}
