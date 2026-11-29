import type { RuleRef } from "../call.ts";
import { PROVIDER_FIELDS } from "../call.ts";
import { canonicalHash } from "../canonical.ts";
import {
  type ConditionInput,
  compileCondition,
  dottedField,
  type IssuePath,
  literalStrings,
  type Report,
} from "./condition.ts";
import { type FieldRef, TEXT_FIELDS, type TextField } from "./facts.ts";
import { type CompiledHideEntry, compileHideEntry } from "./hide-entry.ts";
import type { Condition } from "./match.ts";
import {
  type Decision,
  FIXED_MATCH_KEYS,
  type MatchInput,
  type RuleInput,
  type RulesFileInput,
  ValueCondition,
} from "./schema.ts";

/**
 * Turns a schema-valid rules file into the form the evaluator runs: regexes
 * compiled, addresses and domains normalized, state checks pinned to the
 * services that have them. Pure: the loader supplies line numbers.
 */

export type Layer = "org" | "owner";

/**
 * The state checks heel has, and the only actions and providers each can
 * run on. Naming one anywhere else is a load
 * error (I-23).
 */
export const STATE_CHECKS = {
  all_in_thread: { actions: ["email.send"], providers: ["gmail", "outlook"] },
  checks: {
    actions: ["github.merge", "github.workflow.merge"],
    providers: ["github", "cli:gh"],
  },
} as const satisfies Record<string, { actions: readonly string[]; providers: readonly string[] }>;
export type StateCheck = keyof typeof STATE_CHECKS;
/** The rule key each state check is written under. */
const STATE_CHECK_KEY: Record<StateCheck, string> = {
  all_in_thread: "recipients",
  checks: "checks",
};

export interface ItemsCheck {
  over: number;
  /** null: this call's items alone. */
  per: "run" | "hour" | null;
}

export interface CompiledRule {
  ref: RuleRef;
  /** 1-based position in its file; `heel rules test` cases name rules by it. */
  index: number;
  layer: Layer;
  /** sha256 of canonical `{match, then}`: standing approvals bind to it and lapse when it changes. */
  hash: string;
  /** The rule's `then`, renamed so a compiled rule is never mistaken for a thenable. */
  decision: Decision;
  watch: boolean;
  /** The rule's `match` as written: heel's suggestions carry the asking rule's conditions. */
  match: Readonly<Record<string, unknown>>;
  /** The plain conditions, ANDed. */
  conditions: readonly Condition<FieldRef>[];
  items: ItemsCheck | null;
  stateChecks: readonly StateCheck[];
  /**
   * Actions and tools this rule names literally; a persistence call needs one
   * (I-70). Accounts too, so `heel rules check` can flag names that don't exist.
   */
  names: {
    actions: ReadonlySet<string>;
    tools: ReadonlySet<string>;
    accounts: ReadonlySet<string>;
  };
  /**
   * `persistence: false`: the rule never matches a call that outlives heel,
   * so it doesn't count as naming one either (I-70).
   */
  excludesPersistence: boolean;
}

export interface CompiledRulesFile {
  file: string;
  layer: Layer;
  rules: readonly CompiledRule[];
  hide: readonly CompiledHideEntry[];
  /** sha256 of the hide entries as written; hidden-id verdict caches key on it. */
  hideHash: string;
}

/** A problem found while compiling; the loader turns the path into file:line:col. */
export interface RuleIssue {
  path: IssuePath;
  message: string;
}

export type CompileResult =
  | { ok: true; file: CompiledRulesFile; warnings: readonly RuleIssue[] }
  | { ok: false; errors: readonly RuleIssue[]; warnings: readonly RuleIssue[] };

export interface CompileSource {
  file: string;
  layer: Layer;
  lineOf(path: IssuePath): number;
}

const FIXED = new Set<string>(FIXED_MATCH_KEYS);

/** The fixed keys that read one text field; `kind` is one of them. */
const TEXT_KEYS = TEXT_FIELDS satisfies readonly (TextField & (typeof FIXED_MATCH_KEYS)[number])[];

export function compileRulesFile(input: RulesFileInput, source: CompileSource): CompileResult {
  const errors: RuleIssue[] = [];
  const rules = (input.rules ?? []).map((rule, i) =>
    compileRule(rule, i, source, (path, message) => errors.push({ path, message })),
  );
  const hide = (input.hide ?? []).map((entry, i) =>
    compileHideEntry(entry.email, ["hide", i, "email"], source, (path, message) =>
      errors.push({ path, message }),
    ),
  );
  errors.push(...duplicateNames(input.rules ?? []));
  const warnings = lintRules(rules, input.rules ?? []);
  if (errors.length > 0) return { ok: false, errors, warnings };
  return {
    ok: true,
    warnings,
    file: {
      file: source.file,
      layer: source.layer,
      rules,
      hide,
      hideHash: canonicalHash(input.hide ?? []),
    },
  };
}

function compileRule(
  rule: RuleInput,
  i: number,
  source: CompileSource,
  report: Report,
): CompiledRule {
  const at: IssuePath = ["rules", i];
  if (source.layer === "org" && rule.then === "allow") {
    report([...at, "then"], "org rules can only deny or ask (I-12)");
  }

  const conditions: Condition<FieldRef>[] = [];
  const stateChecks: StateCheck[] = [];
  const match = rule.match;
  const add = (key: string, raw: ConditionInput, field: FieldRef, addresses: boolean) => {
    const compiled = compileCondition(key, raw, field, addresses, [...at, "match", key], report);
    conditions.push(compiled.condition);
    if (compiled.allInThread) stateChecks.push("all_in_thread");
  };

  for (const name of TEXT_KEYS) {
    const raw = match[name];
    if (raw !== undefined) add(name, raw, { kind: "text", name }, false);
  }
  if (match.recipients !== undefined)
    add("recipients", match.recipients, { kind: "recipients" }, true);
  if (match.argv !== undefined) add("argv", match.argv, { kind: "argv" }, false);
  if (match.persistence !== undefined) {
    add("persistence", match.persistence, { kind: "persistence" }, false);
  }
  for (const name of PROVIDER_FIELDS) {
    const raw = match[name];
    if (raw !== undefined) add(name, raw, { kind: "provider", name }, false);
  }
  if (match.checks !== undefined) stateChecks.push("checks");

  for (const [key, raw] of Object.entries(match)) {
    if (FIXED.has(key)) continue;
    const field = dottedField(key);
    if (field === null) {
      report(
        [...at, "match", key],
        `unknown match key "${key}"; use ${FIXED_MATCH_KEYS.join(", ")}, args.<path>, body.<path>, query.<name> or flags.<name>`,
      );
      continue;
    }
    const value = ValueCondition.safeParse(raw);
    if (!value.success) {
      report([...at, "match", key], "expected a value or an object of operators");
      continue;
    }
    add(key, value.data, field, false);
  }

  checkStateServices(match, stateChecks, at, report);

  return {
    ref: { name: rule.name ?? null, file: source.file, line: source.lineOf(at) },
    index: i + 1,
    layer: source.layer,
    hash: ruleContentHash(rule),
    decision: rule.then,
    watch: rule.watch ?? false,
    match: rule.match,
    conditions,
    items: itemsCheck(match.items),
    stateChecks,
    excludesPersistence:
      match.persistence === false ||
      (typeof match.persistence === "object" && match.persistence.equals === false),
    names: {
      actions: literalStrings(match.action),
      tools: literalStrings(match.tool),
      accounts: literalStrings(match.account),
    },
  };
}

function itemsCheck(items: MatchInput["items"]): ItemsCheck | null {
  if (items === undefined) return null;
  return { over: items.over, per: items.per ?? null };
}

/** Standing approvals bind to this; renaming or moving a rule keeps it. */
export function ruleContentHash(rule: Pick<RuleInput, "match" | "then">): string {
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key; the hash covers the file's own shape.
  return canonicalHash({ match: rule.match, then: rule.then });
}

/**
 * I-23: a state check only exists on the services that have it, so the rule
 * must pin `action` (and `provider`, if it names one) to those with literal
 * values. A rule that leaves either open could reach a call heel has no
 * lookup for. Operators on one key are ANDed, so a `matches` beside the
 * literals can only narrow them further.
 */
function checkStateServices(
  match: MatchInput,
  stateChecks: readonly StateCheck[],
  at: IssuePath,
  report: Report,
): void {
  for (const check of new Set(stateChecks)) {
    const service = STATE_CHECKS[check];
    const path = [...at, "match", STATE_CHECK_KEY[check]];
    const actions = literalStrings(match.action);
    const allowed = new Set<string>(service.actions);
    const supported = (set: ReadonlySet<string>, values: ReadonlySet<string>) =>
      values.size > 0 && [...values].every((value) => set.has(value));
    if (!supported(allowed, actions)) {
      report(
        path,
        `${check} is a state check heel has only for action ${service.actions.join(", ")}; name that action in this rule (I-23)`,
      );
    }
    if (match.provider !== undefined) {
      const providers = new Set<string>(service.providers);
      if (!supported(providers, literalStrings(match.provider))) {
        report(
          path,
          `${check} is a state check heel has only on ${service.providers.join(", ")} (I-23)`,
        );
      }
    }
  }
}

function duplicateNames(rules: readonly RuleInput[]): RuleIssue[] {
  const seen = new Set<string>();
  const issues: RuleIssue[] = [];
  rules.forEach((rule, i) => {
    if (rule.name === undefined) return;
    if (seen.has(rule.name)) {
      issues.push({
        path: ["rules", i, "name"],
        message: `rule name "${rule.name}" is already used in this file`,
      });
    }
    seen.add(rule.name);
  });
  return issues;
}

/**
 * Warnings for `heel rules check`. A `per: run` limit does nothing for calls
 * without a run id (I-26), so the README pairs each with an hourly limit on
 * the same action below it.
 */
function lintRules(rules: readonly CompiledRule[], inputs: readonly RuleInput[]): RuleIssue[] {
  const warnings: RuleIssue[] = [];
  rules.forEach((rule, i) => {
    if (rule.items?.per !== "run") return;
    const action = canonicalHash(inputs[i]?.match.action ?? null);
    const pairedBelow = rules.slice(i + 1).some((other, j) => {
      const otherInput = inputs[i + 1 + j];
      return (
        other.items?.per === "hour" && canonicalHash(otherInput?.match.action ?? null) === action
      );
    });
    if (!pairedBelow) {
      warnings.push({
        path: ["rules", i, "match", "items", "per"],
        message:
          "a per: run limit doesn't apply to calls without a run id; add a per: hour rule for the same action below it",
      });
    }
  });
  return warnings;
}
