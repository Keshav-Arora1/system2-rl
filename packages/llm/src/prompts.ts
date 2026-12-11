/**
 * Prompt builders. Everything a model sees is generated from the domain spec
 * (actions, rule texts, renderers), so prompts and the Cypher rules cannot
 * drift apart. The proposer prompt is deliberately small: the goal, the
 * current state, and what was already tried or rejected here. That is the
 * "minimal pruned frontier": no history, no long reasoning, few tokens.
 */
import {
  formatCall,
  type ActionCall,
  type DomainSpec,
  type Problem,
  type ProposalRequest,
  type RuleSpec,
} from "@s2rl/engine";
import type { ChatMessage } from "./types.ts";

function uniqueRules(domain: DomainSpec): RuleSpec[] {
  const seen = new Set<string>();
  const out: RuleSpec[] = [];
  for (const rule of [...domain.actions.flatMap((a) => a.pre), ...domain.invariants]) {
    if (seen.has(rule.text)) continue;
    seen.add(rule.text);
    out.push(rule);
  }
  return out;
}

/** Actions and rules in plain words, shared by every prompt. */
export function domainBrief(domain: DomainSpec): string {
  const actions = domain.actions.map((a) => {
    const params = a.params.map((p) => `${p.name}: ${p.doc}`).join("; ");
    return `- ${a.name}(${a.params.map((p) => p.name).join(", ")}): ${a.summary}${params ? ` (${params})` : ""}`;
  });
  const rules = uniqueRules(domain).map((r) => `- ${r.text}`);
  return [
    `World: ${domain.title}. ${domain.summary}`,
    "",
    "Actions:",
    ...actions,
    "",
    "Rules (a move that breaks a rule is rejected):",
    ...rules,
  ].join("\n");
}

/** How a move is written in JSON answers: [action, arg1, arg2, ...]. */
export function moveSyntax(domain: DomainSpec): string {
  const first = domain.actions[0];
  if (!first) return '["action"]';
  return `["${first.name}", ${first.params.map((p) => `"<${p.name}>"`).join(", ")}]`;
}

export function callToArray(domain: DomainSpec, call: ActionCall): Array<string | number> {
  const spec = domain.actions.find((a) => a.name === call.action);
  if (!spec) return [call.action];
  return [call.action, ...spec.params.map((p) => call.args[p.name] ?? "?")];
}

function list(domain: DomainSpec, calls: ActionCall[]): string {
  return calls
    .map((c) =>
      formatCall(
        c,
        domain.actions.find((a) => a.name === c.action),
      ),
    )
    .join(", ");
}

export function proposerMessages(req: ProposalRequest): ChatMessage[] {
  const { domain, k } = req;
  const system = [
    domainBrief(domain),
    "",
    `You suggest the next move toward the goal. Reply with JSON only, no prose: {"moves": [${moveSyntax(domain)}, ...]} with exactly ${k} different moves, best first.`,
  ].join("\n");
  const last = req.path[req.path.length - 1];
  const lines = [
    `Goal: ${req.goalText}`,
    `Now: ${domain.renderState(req.state)}`,
    `Moves so far: ${req.path.length}${last ? ` (last: ${list(domain, [last])})` : ""}`,
  ];
  if (req.hints.length > 0) lines.push(`Worked here before: ${list(domain, req.hints)}`);
  if (req.tried.length > 0) lines.push(`Already explored from here: ${list(domain, req.tried)}`);
  if (req.rejected.length > 0) {
    const shown = req.rejected.slice(-6).map((r) => `${list(domain, [r.call])}: ${r.why}`);
    lines.push(`Rejected here (do not repeat): ${shown.join("; ")}`);
  }
  if (req.feedback) lines.push(req.feedback);
  lines.push(`Give ${k} moves.`);
  return [
    { role: "system", content: system },
    { role: "user", content: lines.join("\n") },
  ];
}

export function plannerMessages(domain: DomainSpec, problem: Problem): ChatMessage[] {
  const start = domain.build(problem.instance);
  const system = [
    domainBrief(domain),
    "",
    `Plan the whole solution before answering. Then reply with JSON only: {"plan": [${moveSyntax(domain)}, ...]} listing every move in order, starting from the start state.`,
  ].join("\n");
  const user = [
    `Goal: ${domain.describeGoal(problem.instance)}`,
    `Start: ${domain.renderState(start)}`,
    "Return the complete plan.",
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function plannerFeedback(failure: string, stateText: string): string {
  return [
    `That plan fails: ${failure}.`,
    `World just before the failing move: ${stateText}`,
    'Send a corrected complete plan from the START state, as JSON only: {"plan": [...]}.',
  ].join("\n");
}
