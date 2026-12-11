/**
 * Frozen suites. A suite is a directory of JSONL files (one problem per line)
 * plus a manifest with each file's SHA-256. Problems are generated from seeds
 * derived from the suite name, so regenerating gives identical files, and
 * `verifySuite` proves nobody edited them after the fact.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getDomain } from "@s2rl/domains";
import { createRng, deriveSeed, stableStringify, type Problem } from "@s2rl/engine";

export interface SuiteSpec {
  name: string;
  domains: Array<{ domain: string; levels: number[]; perLevel: number }>;
}

export interface SuiteManifest {
  name: string;
  createdAt: string;
  generator: string;
  files: Array<{
    file: string;
    domain: string;
    levels: number[];
    problems: number;
    sha256: string;
  }>;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function generateProblems(
  suite: string,
  domainId: string,
  levels: number[],
  perLevel: number,
): Problem[] {
  const domain = getDomain(domainId);
  const problems: Problem[] = [];
  for (const level of levels) {
    for (let i = 0; i < perLevel; i++) {
      const seed = deriveSeed(suite, domainId, level, i);
      const instance = domain.generate(createRng(seed), level);
      const reference = domain.reference?.(instance);
      problems.push({
        id: `${domainId}-L${level}-${String(i + 1).padStart(2, "0")}`,
        domain: domainId,
        level,
        seed,
        instance,
        ...(reference ? { referenceLength: reference.length } : {}),
      });
    }
  }
  return problems;
}

/** Write a suite to `dir` (refuses to overwrite a different existing suite). */
export function freezeSuite(dir: string, spec: SuiteSpec, now = new Date()): SuiteManifest {
  mkdirSync(dir, { recursive: true });
  const files: SuiteManifest["files"] = [];
  for (const part of spec.domains) {
    const problems = generateProblems(spec.name, part.domain, part.levels, part.perLevel);
    const text = `${problems.map((p) => stableStringify(p)).join("\n")}\n`;
    const file = `${part.domain}.jsonl`;
    const path = join(dir, file);
    if (existsSync(path) && readFileSync(path, "utf8") !== text) {
      throw new Error(
        `${path} already exists with different content. Frozen suites are never overwritten; pick a new suite name.`,
      );
    }
    writeFileSync(path, text);
    files.push({
      file,
      domain: part.domain,
      levels: part.levels,
      problems: problems.length,
      sha256: sha256(text),
    });
  }
  const manifestPath = join(dir, "manifest.json");
  const previous = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, "utf8")) as SuiteManifest)
    : null;
  const merged = new Map((previous?.files ?? []).map((f) => [f.file, f]));
  for (const f of files) merged.set(f.file, f);
  const manifest: SuiteManifest = {
    name: spec.name,
    createdAt: previous?.createdAt ?? now.toISOString(),
    generator: "s2rl bench freeze (seeds = deriveSeed(suite, domain, level, index))",
    files: [...merged.values()].sort((a, b) => a.file.localeCompare(b.file)),
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function readManifest(dir: string): SuiteManifest {
  return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as SuiteManifest;
}

/** Check every file against the manifest hash. */
export function verifySuite(dir: string): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const manifest = readManifest(dir);
  for (const f of manifest.files) {
    const path = join(dir, f.file);
    if (!existsSync(path)) {
      problems.push(`${f.file}: missing`);
      continue;
    }
    const actual = sha256(readFileSync(path, "utf8"));
    if (actual !== f.sha256)
      problems.push(
        `${f.file}: hash ${actual.slice(0, 12)} does not match manifest ${f.sha256.slice(0, 12)}`,
      );
  }
  const listed = new Set(manifest.files.map((f) => f.file));
  for (const file of readdirSync(dir)) {
    if (file.endsWith(".jsonl") && !listed.has(file)) problems.push(`${file}: not in the manifest`);
  }
  return { ok: problems.length === 0, problems };
}

export function loadSuite(dir: string): Problem[] {
  const manifest = readManifest(dir);
  return manifest.files.flatMap((f) =>
    readFileSync(join(dir, f.file), "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Problem),
  );
}
