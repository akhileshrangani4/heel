import { type ConditionInput, compileCondition, type IssuePath, type Report } from "./condition.ts";
import type { Condition } from "./match.ts";
import type { HideEmailInput, LOOKS_LIKE } from "./schema.ts";

/**
 * Compiles one `hide:` entry of a rules file into the conditions core/hide.ts
 * checks each message against. Pure.
 */

export type HideField = "from" | "to" | "subject" | "labels";
export type LooksLike = (typeof LOOKS_LIKE)[number];

export interface CompiledHideEntry {
  file: string;
  line: number;
  conditions: readonly Condition<HideField>[];
  looksLike: readonly LooksLike[];
}

export function compileHideEntry(
  entry: HideEmailInput,
  at: IssuePath,
  source: { file: string; lineOf(path: IssuePath): number },
  report: Report,
): CompiledHideEntry {
  const conditions: Condition<HideField>[] = [];
  const add = (field: HideField, raw: ConditionInput | undefined, addresses: boolean) => {
    if (raw === undefined) return;
    conditions.push(
      compileCondition(field, raw, field, addresses, [...at, field], report).condition,
    );
  };
  add("from", entry.from, true);
  add("to", entry.to, true);
  add("subject", entry.subject, false);
  add("labels", entry.labels, false);
  const looksLike =
    entry.looks_like === undefined
      ? []
      : typeof entry.looks_like === "string"
        ? [entry.looks_like]
        : [...new Set(entry.looks_like)];
  if (conditions.length === 0 && looksLike.length === 0) {
    report(at, "a hide entry needs at least one of from, to, subject, labels or looks_like");
  }
  return { file: source.file, line: source.lineOf(at), conditions, looksLike };
}
