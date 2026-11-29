import { z } from "zod";
import { CaseCall, CaseInputError, caseFacts, count, type ReadCommand } from "./case-call.ts";
import type { CompiledRule, Layer, StateCheck } from "./compile.ts";
import {
  DENY_REASONS,
  evaluate,
  NO_STANDING_APPROVALS,
  type RuleSet,
  type StateOutcome,
  type Verdict,
} from "./evaluate.ts";
import { DECISIONS } from "./schema.ts";

/**
 * `heel rules test cases.yaml`:
 * offline cases run against the pure evaluator with no provider access.
 * State-check results and prior counts come from the case. Pure.
 */

const StateResult = z.enum(["pass", "passing", "fail", "failing", "unavailable"]);
type StateResultInput = z.output<typeof StateResult>;

/**
 * Which rule decided: a number is that rule's position in the user's file,
 * `org:<n>` a position in org-rules.yaml, `default` the default deny, and
 * any other string a rule's `name`.
 */
const RuleId = z.union([z.int().positive(), z.string().min(1)]);
type RuleIdInput = z.output<typeof RuleId>;

const Case = z.strictObject({
  name: z.string().min(1),
  /** Whose rules apply; defaults to `heel rules test --user`. */
  user: z.string().min(1).optional(),
  call: CaseCall,
  /** Items this agent already used before this call. */
  counts: z.strictObject({ run: count.optional(), hour: count.optional() }).optional(),
  state: z
    .strictObject({ checks: StateResult.optional(), all_in_thread: StateResult.optional() })
    .optional(),
  expect: z.strictObject({
    decision: z.enum(DECISIONS),
    rule: RuleId.optional(),
    reason: z.enum(DENY_REASONS).optional(),
    /** The `watch: true` rules that matched on the way, in order. */
    watched: z.array(RuleId).optional(),
  }),
});
export type RulesCase = z.output<typeof Case>;

export const RulesCasesFile = z.strictObject({ cases: z.array(Case).min(1) });

export type CaseResult =
  | { name: string; outcome: "pass"; actual: string }
  | { name: string; outcome: "fail"; expected: string; actual: string }
  /** The case can't be run as written, e.g. it reaches a state check it gives no result for. */
  | { name: string; outcome: "error"; message: string };

/**
 * Runs one case. `defaultUser` is the user whose rules apply when the case
 * names none; null when there is no single obvious one.
 */
export function runCase(
  set: RuleSet,
  testCase: RulesCase,
  defaultUser: string | null,
  readCommand?: ReadCommand,
): CaseResult {
  try {
    const owner = caseOwner(set, testCase.user ?? defaultUser);
    const evaluation = evaluate(set, {
      owner,
      facts: caseFacts(testCase.call, readCommand),
      mode: "enforce",
      state: (check, rule) => caseState(testCase, check, rule),
      counted: (_rule, per) => testCase.counts?.[per] ?? 0,
      standing: NO_STANDING_APPROVALS,
    });
    const actual = describeVerdict(
      evaluation.verdict,
      evaluation.watched.map((w) => w.rule),
    );
    const { expect } = testCase;
    const { verdict } = evaluation;
    const pass =
      verdict.decision === expect.decision &&
      (expect.rule === undefined || verdictRuleIs(verdict, expect.rule)) &&
      (expect.reason === undefined ||
        (verdict.decision === "deny" && verdict.reason === expect.reason)) &&
      (expect.watched === undefined ||
        (expect.watched.length === evaluation.watched.length &&
          expect.watched.every((id, i) => ruleIs(evaluation.watched[i]?.rule ?? null, id))));
    if (pass) return { name: testCase.name, outcome: "pass", actual };
    return { name: testCase.name, outcome: "fail", expected: describeExpect(testCase), actual };
  } catch (error) {
    if (!(error instanceof CaseInputError)) throw error;
    return { name: testCase.name, outcome: "error", message: error.message };
  }
}

/**
 * A named user must have a rules file: a typo would otherwise run every
 * case against no rules at all and pass any case expecting a deny. With no
 * user named, an install with no owner files runs org rules alone.
 */
function caseOwner(set: RuleSet, user: string | null): string {
  if (user !== null) {
    if (!set.owners.has(user)) throw new CaseInputError(`no rules file for user "${user}"`);
    return user;
  }
  if (set.owners.size > 0) {
    throw new CaseInputError(
      `several users have rules files (${[...set.owners.keys()].join(", ")}); name one with --user or the case's user`,
    );
  }
  // No owner rules exist, so any name that has no file selects org rules alone.
  return "";
}

const STATE_OUTCOMES: Record<StateResultInput, StateOutcome> = {
  pass: "pass",
  passing: "pass",
  fail: "fail",
  failing: "fail",
  unavailable: "unavailable",
};

function caseState(testCase: RulesCase, check: StateCheck, rule: CompiledRule): StateOutcome {
  const given = testCase.state?.[check];
  if (given === undefined) {
    throw new CaseInputError(
      `the call reaches ${describeRule(rule)}, which needs state.${check}; give pass, fail or unavailable`,
    );
  }
  return STATE_OUTCOMES[given];
}

const ORG_RULE_ID = /^org:([1-9][0-9]*)$/;

function verdictRuleIs(verdict: Verdict, id: RuleIdInput): boolean {
  if (id === "default") return verdict.decision === "deny" && verdict.reason === "no_rule_matched";
  return ruleIs(verdict.rule, id);
}

function ruleIs(rule: CompiledRule | null, id: RuleIdInput): boolean {
  if (rule === null) return false;
  if (typeof id === "number") return rule.layer === "owner" && rule.index === id;
  const org = ORG_RULE_ID.exec(id);
  if (org !== null) return rule.layer === "org" && rule.index === Number(org[1]);
  return rule.ref.name === id;
}

const LAYER_PREFIX: Record<Layer, string> = { org: "org:", owner: "rule " };

export function describeRule(rule: CompiledRule): string {
  const position = `${LAYER_PREFIX[rule.layer]}${rule.index}`;
  const where = `(${rule.ref.file}:${rule.ref.line})`;
  if (rule.ref.name === null) return `${position} ${where}`;
  return `${position} "${rule.ref.name}" ${where}`;
}

function describeVerdict(verdict: Verdict, watched: readonly CompiledRule[]): string {
  const text = describeDecision(verdict);
  if (watched.length === 0) return text;
  return `${text}; watched ${watched.map(describeRule).join(", ")}`;
}

function describeDecision(verdict: Verdict): string {
  if (verdict.decision === "deny" && verdict.rule === null) {
    if (verdict.reason === "no_rule_matched") return "deny by default";
    return `deny (${verdict.reason})`;
  }
  if (verdict.decision === "deny" && verdict.reason !== "rule") {
    return `deny (${verdict.reason}) at ${describeRule(verdict.rule ?? unreachable())}`;
  }
  return `${verdict.decision} by ${describeRule(verdict.rule ?? unreachable())}`;
}

function describeExpect(testCase: RulesCase): string {
  const { decision, rule, reason, watched } = testCase.expect;
  const parts: string[] = [decision];
  if (rule !== undefined) parts.push(`rule ${String(rule)}`);
  if (reason !== undefined) parts.push(`reason ${reason}`);
  if (watched !== undefined) parts.push(`watched [${watched.map(String).join(", ")}]`);
  return parts.join(", ");
}

function unreachable(): never {
  throw new Error("a verdict that isn't a rule-less deny always names its rule");
}
