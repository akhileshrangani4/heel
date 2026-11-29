import { combined, type Recipients, recipientsCondition } from "./learned-match.ts";
import type { DecidedCall, LearnedRule } from "./learning.ts";
import { type CompiledRule, compileRulesFile } from "./rules/compile.ts";
import { evaluate, NO_STANDING_APPROVALS, type RuleSet } from "./rules/evaluate.ts";
import { factsOf } from "./rules/facts.ts";
import { RulesFile } from "./rules/schema.ts";

/**
 * Turns a group of decided calls into the rule heel would suggest for it,
 * and says in words what the suggestion rests on. Pure.
 */

export interface Group {
  agentId: string;
  agentName: string;
  decision: "approved" | "denied";
  account: string;
  /** The action, or the tool when the call had none. */
  subject: string;
  byAction: boolean;
  tool: string;
  persistent: boolean;
  repo: string | undefined;
  calendar: string | undefined;
  recipients: Recipients;
  asker: CompiledRule | null;
  calls: DecidedCall[];
}

/** The rule a person's decisions suggest: what they approved, allow; what they denied, deny. */
const RULE_DECISION: Record<Group["decision"], LearnedRule["decision"]> = {
  approved: "allow",
  denied: "deny",
};

export function ownFields(group: Group): Record<string, unknown> {
  const ours: Record<string, unknown> = { agent: group.agentName, account: group.account };
  if (group.byAction) ours["action"] = group.subject;
  ours["tool"] = group.tool;
  ours["persistence"] = false;
  if (group.repo !== undefined) ours["repo"] = group.repo;
  if (group.calendar !== undefined) ours["calendar"] = group.calendar;
  const recipients = recipientsCondition(group.recipients);
  if (recipients !== undefined) ours["recipients"] = recipients;
  return ours;
}

export function draft(group: Group, asker: CompiledRule): LearnedRule["rule"] | null {
  const then = RULE_DECISION[group.decision];
  const match = combined(asker.match, ownFields(group));
  if (match === null) return null;
  return { match, then };
}

export function compiled(rule: LearnedRule["rule"]): CompiledRule | null {
  const parsed = RulesFile.safeParse({ rules: [rule] });
  if (!parsed.success) return null;
  const result = compileRulesFile(parsed.data, {
    file: "suggestion",
    layer: "owner",
    lineOf: () => 0,
  });
  if (!result.ok) return null;
  return result.file.rules[0] ?? null;
}

/** Whether the person's rules still ask about this call, by this rule (no lookups or counts). */
export function stillAskedBy(
  rules: RuleSet | null,
  owner: string,
  decided: DecidedCall,
  asker: CompiledRule,
): boolean {
  const { verdict } = evaluate(rules, {
    owner,
    facts: factsOf(decided.call, decided.agentName),
    mode: "enforce",
    state: () => "unavailable",
    counted: () => 0,
    standing: NO_STANDING_APPROVALS,
  });
  return (
    verdict.decision === "ask" &&
    verdict.rule.hash === asker.hash &&
    verdict.rule.layer === "owner" &&
    !verdict.rule.watch
  );
}

function shortDate(at: Date): string {
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** What the decisions had in common, for the evidence line. */
function shapeOf(group: Group): string {
  const parts: string[] = [];
  if (group.repo !== undefined) parts.push(`in ${group.repo}`);
  if (group.calendar !== undefined) parts.push(`on calendar ${group.calendar}`);
  const r = group.recipients;
  if (r.kind === "none") parts.push("with no one invited or addressed");
  if (r.kind === "addresses") parts.push(`to ${r.values.join(", ")}`);
  if (parts.length === 0) return "";
  return `, all ${parts.join(", ")}`;
}

function dayCount(days: number): string {
  if (days === 1) return "1 day";
  return `${days} days`;
}

export function evidence(group: Group, count: number, days: number, since: Date): string {
  return `${group.decision} ${count} times on ${dayCount(days)} since ${shortDate(since)}${shapeOf(group)}`;
}
