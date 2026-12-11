/**
 * Lenient JSON extraction from model output. Models wrap JSON in prose, code
 * fences, or return several objects; small models leave trailing commas.
 * We return the LAST balanced JSON value that parses (answers come after
 * any reasoning), preferring one that has the wanted key.
 */

/**
 * Balanced JSON-looking spans. A closer that does not match (a model writing
 * `]}` as `}`) is repaired to the expected closer, and a span still open at
 * the end of the text is closed, so near-miss JSON is still read.
 */
function candidates(text: string): string[] {
  const found: string[] = [];
  const stack: string[] = [];
  let buf = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (stack.length === 0 && ch !== "{" && ch !== "[") continue;
    if (inString) {
      buf += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      buf += ch;
      continue;
    }
    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]");
      buf += ch;
    } else if (ch === "}" || ch === "]") {
      const expected = stack.pop() as string;
      buf += expected;
      if (expected !== ch) {
        // A mismatched closer usually means one closer is missing: e.g. `[[...]} }`.
        // If the next closer we expect is the one the model wrote, close both.
        if (stack[stack.length - 1] === ch) buf += stack.pop();
      }
      if (stack.length === 0) {
        found.push(buf);
        buf = "";
      }
    } else {
      buf += ch;
    }
  }
  if (stack.length > 0 && buf.length > 0) found.push(buf + stack.reverse().join(""));
  return found;
}

function tryParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    try {
      // Common small-model slips: trailing commas, single quotes.
      return JSON.parse(raw.replace(/,\s*([}\]])/g, "$1").replace(/'/g, '"'));
    } catch {
      return undefined;
    }
  }
}

/** Extract a JSON value from text, preferring the last object containing `wantKey`. */
export function extractJson(text: string, wantKey?: string): unknown {
  const stripped = text.replace(/```(?:json)?/gi, "\n");
  const values = candidates(stripped)
    .map(tryParse)
    .filter((v) => v !== undefined);
  if (values.length === 0) return undefined;
  if (wantKey) {
    for (let i = values.length - 1; i >= 0; i--) {
      const v = values[i];
      if (
        v &&
        typeof v === "object" &&
        !Array.isArray(v) &&
        wantKey in (v as Record<string, unknown>)
      )
        return v;
    }
  }
  return values[values.length - 1];
}

/** Pull a list of items out of `{ [key]: [...] }`, a bare array, or the first array-valued property. */
export function extractList(value: unknown, key: string): unknown[] | undefined {
  if (Array.isArray(value)) {
    // A single move like ["move","A","table"] is a list of strings; wrap it.
    if (value.length > 0 && value.every((v) => typeof v === "string") && value.length <= 4)
      return [value];
    return value;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj[key])) return obj[key] as unknown[];
    for (const v of Object.values(obj)) if (Array.isArray(v)) return v;
    if ("action" in obj) return [obj];
  }
  return undefined;
}
