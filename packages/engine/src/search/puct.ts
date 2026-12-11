/**
 * PUCT tree search (AlphaZero-style) for single-agent planning.
 *
 * - The proposer plays the role of the policy network: its ranking becomes
 *   the prior P of each child (rank 0 gets the largest share).
 * - The domain heuristic, evaluated in the fork by Cypher, plays the role of
 *   the value network: value = progress toward the goal in [0, 1].
 * - Selection maximizes Q + c * P * sqrt(N_parent) / (1 + N_child).
 * Each expansion is one proposer call, so the budget is in model requests.
 */
import {
  runStrategy,
  skillSolution,
  solutionAt,
  type SearchContext,
  type SearchNode,
  type SearchResult,
  type Solution,
} from "./common.ts";

interface TreeNode {
  node: SearchNode;
  n: number;
  w: number;
  prior: number;
  expanded: boolean;
  children: TreeNode[];
}

export async function puctSearch(ctx: SearchContext): Promise<SearchResult> {
  return runStrategy(ctx, async (c) => body(c));
}

function value(node: SearchNode, rootH: number): number {
  if (node.done) return 1;
  return Math.max(0, Math.min(1, 1 - node.h / Math.max(1, rootH + 1)));
}

function priors(children: SearchNode[]): number[] {
  const raw = children.map((c) => Math.exp(-c.rank / 1.5));
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  return raw.map((x) => x / sum);
}

async function body(ctx: SearchContext): Promise<Solution | null> {
  const { cPuct, maxDepth } = ctx.config;
  const rootNode = ctx.root();
  if (rootNode.done) return solutionAt(ctx, rootNode);
  const fromSkill = skillSolution(ctx, rootNode);
  if (fromSkill) return fromSkill;

  const rootH = rootNode.h;
  const root: TreeNode = { node: rootNode, n: 0, w: 0, prior: 1, expanded: false, children: [] };

  for (;;) {
    // Selection
    const path: TreeNode[] = [root];
    let current = root;
    while (current.expanded && current.children.length > 0) {
      const parentN = Math.max(1, current.n);
      const fpu = current.n > 0 ? current.w / current.n : 0;
      let best: TreeNode | null = null;
      let bestScore = -Infinity;
      for (const child of current.children) {
        const q = child.n > 0 ? child.w / child.n : fpu;
        const u = (cPuct * child.prior * Math.sqrt(parentN)) / (1 + child.n);
        if (q + u > bestScore) {
          bestScore = q + u;
          best = child;
        }
      }
      if (!best) break;
      current = best;
      path.push(current);
    }

    let v: number;
    if (current.expanded || current.node.depth >= maxDepth) {
      // Dead end: everything below was pruned, or the depth limit was hit.
      v = 0;
      if (current === root) return null;
    } else {
      if (current !== root) {
        const shortcut = skillSolution(ctx, current.node);
        if (shortcut) return shortcut;
      }
      const children = await ctx.expand(current.node);
      current.expanded = true;
      const p = priors(children);
      current.children = children.map((child, i) => ({
        node: child,
        n: 0,
        w: 0,
        prior: p[i] ?? 0,
        expanded: false,
        children: [],
      }));
      const done = children.find((c) => c.done);
      if (done) return solutionAt(ctx, done);
      v = children.length === 0 ? 0 : Math.max(...children.map((c) => value(c, rootH)));
    }

    // Backpropagation
    for (const t of path) {
      t.n += 1;
      t.w += v;
    }
  }
}
