import { createHash } from "node:crypto";
import { isMap, isSeq, parse, parseDocument } from "yaml";
import { compileRulesText } from "../config/rules.ts";
import { formatYamlIssue, YamlValidationError } from "../config/yaml.ts";
import type { Failure } from "../util/result.ts";

/**
 * Editing an owner's rules file from the web app, mostly
 * without YAML: change a rule's decision, remove a rule or a hide entry, or,
 * for those who want it, replace the whole text. heel makes the change on the
 * YAML document, so comments and layout stay, and checks the result loads
 * before anyone can save it. Pure, apart from hashing.
 */

export type RulesEdit =
  | { kind: "decision"; index: number; decision: "allow" | "ask" | "deny" }
  | { kind: "remove-rule"; index: number }
  | { kind: "remove-hide"; index: number }
  | { kind: "replace"; text: string };

export interface RulesFileView {
  rules: { index: number; name: string | null; decision: string; rule: Record<string, unknown> }[];
  hide: { index: number; entry: Record<string, unknown> }[];
  /** Null when the file loads; otherwise every problem, by line. */
  problems: string[] | null;
}

/** The file's text, hashed: what a passkey signs, so only that exact text changes. */
export function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Every problem the text has, as `heel rules check` would list them, or null when it loads. */
export function rulesProblems(text: string, display: string): string[] | null {
  return rulesCheck(text, display).problems;
}

/** The file's problems (null when it loads) and its warnings, as `heel rules check` gives them. */
export function rulesCheck(
  text: string,
  display: string,
): { problems: string[] | null; warnings: string[] } {
  try {
    const { warnings } = compileRulesText(text, display, display, "owner");
    return { problems: null, warnings: warnings.map(formatYamlIssue) };
  } catch (error) {
    if (error instanceof YamlValidationError) {
      return { problems: error.issues.map(formatYamlIssue), warnings: [] };
    }
    // A YAML alias with no anchor, say: not a rules problem heel names, but still not loadable.
    if (error instanceof Error) return { problems: [error.message], warnings: [] };
    throw error;
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return [];
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value === "string") return value;
  return undefined;
}

const EDITED_LIST: Record<Exclude<RulesEdit["kind"], "replace">, "rules" | "hide"> = {
  decision: "rules",
  "remove-rule": "rules",
  "remove-hide": "hide",
};

/** The rules and hide entries a file holds, in order, as plain objects. */
export function viewRules(text: string, display: string): RulesFileView {
  let parsed: unknown = null;
  try {
    parsed = parse(text);
  } catch {
    parsed = null;
  }
  const file = (parsed ?? {}) as { rules?: unknown; hide?: unknown };
  const rules = asList(file.rules).map((raw, index) => {
    const rule = asObject(raw);
    return {
      index,
      name: stringField(rule, "name") ?? null,
      decision: stringField(rule, "then") ?? "?",
      rule,
    };
  });
  const hide = asList(file.hide).map((raw, index) => ({ index, entry: asObject(raw) }));
  return { rules, hide, problems: rulesProblems(text, display) };
}

/** The text after an edit, or why it can't be made. The result may still have problems: check it. */
export function applyEdit(
  text: string,
  edit: RulesEdit,
): { ok: true; text: string } | Failure<"not_rules" | "rule_gone" | "not_a_rule"> {
  if (edit.kind === "replace") return { ok: true, text: edit.text };
  const doc = parseDocument(text);
  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    return {
      ok: false,
      code: "not_rules",
      message: "The file doesn't read as a rules file; edit it directly to fix it first.",
    };
  }
  const list = doc.get(EDITED_LIST[edit.kind], true);
  if (!isSeq(list) || edit.index < 0 || edit.index >= list.items.length) {
    const message = "That rule isn't in the file any more. Reload the page.";
    return { ok: false, code: "rule_gone", message };
  }
  if (edit.kind === "decision") {
    const rule = list.items[edit.index];
    if (!isMap(rule)) {
      return { ok: false, code: "not_a_rule", message: "That rule doesn't read as a rule." };
    }
    rule.set("then", edit.decision);
  } else {
    list.items.splice(edit.index, 1);
  }
  // No line folding: only the edited rule's lines change.
  return { ok: true, text: doc.toString({ lineWidth: 0 }) };
}
