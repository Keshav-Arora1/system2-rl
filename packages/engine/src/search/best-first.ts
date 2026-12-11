/**
 * Best-first lookahead: always expand the most promising open state anywhere
 * in the tree (heuristic + proposer rank + a small cost term). A state may be
 * expanded a second time later ("widening"); the proposer then sees which
 * moves were already tried there and suggests different ones.
 */
import {
  runStrategy,
  score,
  skillSolution,
  solutionAt,
  type SearchContext,
  type SearchNode,
  type SearchResult,
  type Solution,
} from "./common.ts";

const WIDEN_PENALTY = 1.5;
const MAX_EXPANSIONS_PER_NODE = 2;

export async function bestFirstSearch(ctx: SearchContext): Promise<SearchResult> {
  return runStrategy(ctx, async (c) => body(c));
}

async function body(ctx: SearchContext): Promise<Solution | null> {
  const { maxDepth, priorWeight, beamWidth } = ctx.config;
  const root = ctx.root();
  if (root.done) return solutionAt(ctx, root);
  const fromSkill = skillSolution(ctx, root);
  if (fromSkill) return fromSkill;

  const open: Array<{ node: SearchNode; f: number }> = [
    { node: root, f: score(root, priorWeight) },
  ];
  while (open.length > 0) {
    open.sort((a, b) => a.f - b.f);
    const entry = open.shift() as { node: SearchNode; f: number };
    const node = entry.node;
    if (node.depth >= maxDepth) continue;
    if (node !== root && node.expansions === 0) {
      const shortcut = skillSolution(ctx, node);
      if (shortcut) return shortcut;
    }
    const children = await ctx.expand(node);
    const ranked = [...children].sort((a, b) => score(a, priorWeight) - score(b, priorWeight));
    for (const child of ranked.slice(0, Math.max(beamWidth, 1) * 2)) {
      if (child.done) return solutionAt(ctx, child);
      open.push({ node: child, f: score(child, priorWeight) });
    }
    if (node.expansions < MAX_EXPANSIONS_PER_NODE) {
      open.push({ node, f: entry.f + WIDEN_PENALTY });
    }
  }
  return null;
}
