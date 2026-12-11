import { beamSearch } from "./beam.ts";
import { bestFirstSearch } from "./best-first.ts";
import { SearchContext, type SearchInput, type SearchResult } from "./common.ts";
import { puctSearch } from "./puct.ts";

export * from "./common.ts";

/** Run a lookahead search with the configured strategy. */
export async function search(input: SearchInput): Promise<SearchResult> {
  const ctx = new SearchContext(input);
  switch (ctx.config.strategy) {
    case "beam":
      return beamSearch(ctx);
    case "best-first":
      return bestFirstSearch(ctx);
    case "puct":
      return puctSearch(ctx);
    default: {
      const never: never = ctx.config.strategy;
      throw new Error(`Unknown strategy ${String(never)}`);
    }
  }
}
