import { parse } from "yaml";
import { compileRulesText } from "../config/rules.ts";
import { YamlValidationError } from "../config/yaml.ts";
import type { CompiledRule } from "../core/rules/compile.ts";
import type { Failure } from "../util/result.ts";

/**
 * Intent grants: the owner states a task, and a
 * person signs, once, a narrow set of allows for one agent that the rules
 * engine then enforces. A model may draft the `match` from the task's text
 * (see `GrantProposer`), but it never decides a live call: the grant is
 * policy a person signed, evaluated like any rule.
 *
 * A grant is one `match` in the rules language with `then: allow`. It sits
 * after the org's rules and before the owner's own: the org ceiling still
 * holds, and the owner's signature is what lets it run ahead of their file.
 * Like a standing approval it lives in SQLite, never in YAML, and it ends at
 * its expiry or when revoked.
 */

/** A grant's `match`, as written: a YAML flow or block mapping. */
export type GrantMatch = string;

/** Drafts grants from a task description. heel ships none; one plugs in here. */
export interface GrantProposer {
  propose(task: string): Promise<readonly GrantMatch[]>;
}

const MAX_MATCH_LENGTH = 4_000;

/** Keys a YAML or JSON round trip can turn into prototype changes; never part of a match. */
const FORBIDDEN_KEYS = /(?:^|[^A-Za-z0-9_])(?:__proto__|constructor|prototype)(?:$|[^A-Za-z0-9_])/;

export interface CompiledGrant {
  rule: CompiledRule;
  /** The match as heel reads it: what a person signs and what is stored. */
  canonical: string;
}

/**
 * Compiles one grant into a rule the evaluator consults when the owner's
 * rules end in an ask or the default deny. Refused, with a message for the
 * person, unless the compiled rule names a literal action or tool and has at
 * least one condition: a grant must say what it allows, judged on what heel
 * will actually run, not on the text as written.
 */
export function compileGrant(
  match: GrantMatch,
  ref: { id: string },
): ({ ok: true } & CompiledGrant) | Failure<"invalid_grant"> {
  if (match.length > MAX_MATCH_LENGTH) {
    return { ok: false, code: "invalid_grant", message: "That match is too long." };
  }
  if (FORBIDDEN_KEYS.test(match)) {
    return { ok: false, code: "invalid_grant", message: "That match uses a reserved word." };
  }
  let parsed: unknown;
  try {
    parsed = parse(match);
  } catch {
    return { ok: false, code: "invalid_grant", message: "That match isn't valid YAML." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const message = "A match is a mapping, such as { action: email.send }.";
    return { ok: false, code: "invalid_grant", message };
  }
  const canonical = JSON.stringify(parsed);
  const text = `rules:\n  - match: ${canonical}\n    then: allow\n`;
  let rules: readonly CompiledRule[];
  try {
    rules = compileRulesText(text, `grant ${ref.id}`, "grants", "owner").file.rules;
  } catch (error) {
    if (!(error instanceof YamlValidationError)) throw error;
    return {
      ok: false,
      code: "invalid_grant",
      message: `That match isn't valid: ${error.message}`,
    };
  }
  const [rule] = rules;
  if (rule === undefined || rules.length !== 1) {
    return { ok: false, code: "invalid_grant", message: "A grant is exactly one match." };
  }
  if (rule.conditions.length === 0) {
    const message = "A grant must say what it allows; this match allows everything.";
    return { ok: false, code: "invalid_grant", message };
  }
  if (rule.names.actions.size + rule.names.tools.size === 0) {
    const message = "A grant must name the action or tool it allows, such as action: email.send.";
    return { ok: false, code: "invalid_grant", message };
  }
  return {
    ok: true,
    rule: { ...rule, ref: { name: `grant ${ref.id}`, file: "grants", line: 0 } },
    canonical,
  };
}
