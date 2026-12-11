/**
 * Domain registry. To add a world: write `src/<name>/index.ts` exporting a
 * `DomainSpec`, register it here, and add tests (see docs/domains/authoring.md).
 * The shared tests in test/all-domains.test.ts and test/consistency.test.ts
 * then cover it automatically.
 */
import type { DomainSpec } from "@s2rl/engine";
import { blocks } from "./blocks/index.ts";
import { desk } from "./desk/index.ts";
import { hanoi } from "./hanoi/index.ts";
import { migrate } from "./migrate/index.ts";

export const DOMAINS: Record<string, DomainSpec<never>> = {
  blocks: blocks as DomainSpec<never>,
  migrate: migrate as DomainSpec<never>,
  desk: desk as DomainSpec<never>,
  hanoi: hanoi as DomainSpec<never>,
};

export function getDomain(id: string): DomainSpec<unknown> {
  const domain = DOMAINS[id];
  if (!domain) throw new Error(`Unknown domain "${id}". Known: ${Object.keys(DOMAINS).join(", ")}`);
  return domain as unknown as DomainSpec<unknown>;
}

export function domainIds(): string[] {
  return Object.keys(DOMAINS);
}
