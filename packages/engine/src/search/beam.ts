/**
 * Beam lookahead (the default strategy).
 *
 * Depth by depth: expand every state in the beam (one proposer call each,
 * K moves), keep the best `beamWidth` survivors by heuristic and proposer
 * rank, and park the rest in a reserve. If the beam ever dies out, the best
 * reserved states take its place, so a few bad guesses never end the search.
 */
import {
  runStrategy,
  score,
  skillSolution,
  solutionAt,
  StopSearch,
  type SearchContext,
  type SearchNode,
  type SearchResult,
  type Solution,
} from "./common.ts";

export async function beamSearch(ctx: SearchContext): Promise<SearchResult> {
  return runStrategy(ctx, async (c) => body(c));
}

async function body(ctx: SearchContext): Promise<Solution | null> {
  const { beamWidth, maxDepth, priorWeight } = ctx.config;
  const root = ctx.root();
  if (root.done) return solutionAt(ctx, root);
  const fromSkill = skillSolution(ctx, root);
  if (fromSkill) return fromSkill;

  const byScore = (a: SearchNode, b: SearchNode) => score(a, priorWeight) - score(b, priorWeight);
  let beam: SearchNode[] = [root];
  const reserve: SearchNode[] = [];
  let depthLimited = false;

  for (let round = 0; ; round++) {
    const next: SearchNode[] = [];
    for (const node of beam) {
      if (node.depth >= maxDepth) {
        depthLimited = true;
        continue;
      }
      if (node !== root) {
        const shortcut = skillSolution(ctx, node);
        if (shortcut) return shortcut;
      }
      const children = await ctx.expand(node);
      for (const child of children) {
        if (child.done) return solutionAt(ctx, child);
        next.push(child);
      }
    }
    next.sort(byScore);
    beam = next.slice(0, beamWidth);
    reserve.push(...next.slice(beamWidth));
    if (beam.length === 0) {
      reserve.sort(byScore);
      while (beam.length < beamWidth && reserve.length > 0) {
        const candidate = reserve.shift() as SearchNode;
        if (candidate.depth < maxDepth) beam.push(candidate);
        else depthLimited = true;
      }
      if (beam.length === 0) {
        if (depthLimited) throw new StopSearch("max-depth");
        return null;
      }
    }
    ctx.emit({
      type: "select",
      depth: round,
      beam: beam.map((n) => n.id),
      reserve: reserve.length,
    });
  }
}
