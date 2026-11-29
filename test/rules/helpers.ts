import { expect, it } from "vitest";
import { compileRulesText } from "../../src/config/rules.ts";
import type { CompiledRulesFile, Layer } from "../../src/core/rules/compile.ts";
import {
  type EvalContext,
  type Evaluation,
  effectiveDecision,
  evaluate,
  NO_STANDING_APPROVALS,
  type RuleSet,
} from "../../src/core/rules/evaluate.ts";
import type { RuleFacts } from "../../src/core/rules/facts.ts";
import type { Decision } from "../../src/core/rules/schema.ts";
/** The user whose rules file the helpers build; agents in these tests belong to them. */
export const OWNER = "alice";

export function displayFor(layer: Layer): string {
  if (layer === "org") return "org-rules.yaml";
  return `rules/${OWNER}.yaml`;
}

/** Compiles one rules file from YAML text; an invalid one fails the test with its issues. */
export function compileFile(yaml: string, layer: Layer): CompiledRulesFile {
  const compiled = compileText(yaml, layer);
  if (!compiled.ok) throw new Error(compiled.message);
  return compiled.file;
}

function compileText(yaml: string, layer: Layer): ReturnType<typeof compileRulesText> {
  const display = displayFor(layer);
  return compileRulesText(yaml, `/heel/${display}`, display, layer);
}

export function ruleSet(files: { org?: string; owner?: string }): RuleSet {
  return { org: orgFile(files.org), owners: ownerFiles(files.owner) };
}

function orgFile(yaml: string | undefined): CompiledRulesFile | null {
  if (yaml === undefined) return null;
  return compileFile(yaml, "org");
}

function ownerFiles(yaml: string | undefined): ReadonlyMap<string, CompiledRulesFile> {
  if (yaml === undefined) return new Map();
  return new Map([[OWNER, compileFile(yaml, "owner")]]);
}

/** A rules file holding one rule. `match` is YAML flow text, e.g. `{ action: email.send }`. */
export function oneRule(match: string, then: Decision = "allow"): string {
  return `rules:\n  - match: ${match}\n    then: ${then}\n`;
}

export function facts(overrides: Partial<RuleFacts> = {}): RuleFacts {
  return { agent: "inbox-bot", account: "gmail-work", items: 1, ...overrides };
}

/**
 * Evaluates with nothing counted and no standing approvals. A state lookup
 * the test didn't supply fails the test, so none happens by accident.
 */
export function run(
  set: RuleSet | null,
  callFacts: RuleFacts,
  ctx: Partial<Omit<EvalContext, "facts">> = {},
): Evaluation {
  return evaluate(set, {
    owner: OWNER,
    facts: callFacts,
    mode: "enforce",
    state: (check) => {
      throw new Error(`unexpected state lookup: ${check}`);
    },
    counted: () => 0,
    standing: NO_STANDING_APPROVALS,
    ...ctx,
  });
}

/** What heel does with the call under a one-rule owner file that allows on `match`. */
export function allowedBy(match: string, callFacts: RuleFacts): boolean {
  return effectiveDecision(run(ruleSet({ owner: oneRule(match) }), callFacts)) === "allow";
}

/**
 * Table tests per operator (spec: Rules, "How a match is decided"). Each row
 * is a one-rule file that allows on `match`; anything else falls to the
 * default deny, so "allowed" means "the rule matched".
 */
export interface Row {
  name: string;
  match: string;
  call: RuleFacts;
  matches: boolean;
}

export function table(rows: readonly Row[]) {
  it.each(rows)("$name", ({ match, call, matches }) => {
    expect(allowedBy(match, call)).toBe(matches);
  });
}

export const rcpt = (...recipients: string[]) => facts({ action: "email.send", recipients });
export const args = (value: unknown) => facts({ tool: "send_message", args: value });

/** The problems a rules file reports, as `line: message`. */
export function loadErrors(yaml: string, layer: "org" | "owner"): string[] {
  const compiled = compileText(yaml, layer);
  if (compiled.ok) return [];
  return compiled.issues.map((issue) => `${issue.line}: ${issue.message}`);
}
