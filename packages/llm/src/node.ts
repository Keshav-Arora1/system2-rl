/**
 * Node-only helpers: `.env` loading, a JSONL cassette on disk, and a factory
 * that wires the Groq client behind a cassette.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  CassetteClient,
  type CassetteEntry,
  type CassetteMode,
  type CassetteStore,
} from "./cassette.ts";
import { RouterClient, type CompatClientOptions } from "./groq.ts";
import type { ChatClient } from "./types.ts";

export * from "./index.ts";

/** Load KEY=value lines from a .env file without overriding variables already set. */
export function loadDotEnv(path = ".env"): boolean {
  const file = resolve(path);
  if (!existsSync(file)) return false;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

/** Append-only JSONL cassette: one recorded request/response per line, loaded into memory on open. */
export class FileCassette implements CassetteStore {
  readonly path: string;
  readonly #entries = new Map<string, CassetteEntry>();

  constructor(path: string) {
    this.path = resolve(path);
    if (existsSync(this.path)) {
      for (const line of readFileSync(this.path, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as CassetteEntry;
          this.#entries.set(entry.key, entry);
        } catch {
          // A torn last line (crash mid-write) is skipped; earlier lines stay valid.
        }
      }
    }
  }

  get(key: string): CassetteEntry | undefined {
    return this.#entries.get(key);
  }

  put(entry: CassetteEntry): void {
    this.#entries.set(entry.key, entry);
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
  }

  size(): number {
    return this.#entries.size;
  }
}

export interface ClientSetup {
  /** JSONL cassette path; omit for no recording. */
  cassette?: string;
  mode?: CassetteMode;
  /** Keys by env var name (default: process.env). */
  env?: Record<string, string | undefined>;
  /** Client options (pacing, waits); named `groq` for older call sites. */
  groq?: Omit<CompatClientOptions, "provider" | "apiKey" | "apiKeys">;
}

/**
 * Build the chat client used by the CLI and benchmarks. In `replay` mode no
 * API key is needed and no network call is ever made.
 */
export function createChatClient(
  setup: ClientSetup = {},
): ChatClient & { readonly mode: CassetteMode } {
  const mode = setup.mode ?? "record";
  const inner =
    mode === "replay" ? null : new RouterClient(setup.env ?? process.env, setup.groq ?? {});
  if (!setup.cassette) {
    if (!inner) throw new Error("Replay mode needs a cassette file.");
    return Object.assign(inner, { mode: "off" as const });
  }
  return new CassetteClient(inner, new FileCassette(setup.cassette), mode);
}
