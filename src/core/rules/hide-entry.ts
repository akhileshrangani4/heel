import { canonicalHash } from "../canonical.ts";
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
  /**
   * The entry as written, less `except`, hashed: how heel's 30-day log of
   * what it hid names an entry, so the name holds when other entries move
   * and when the owner leaves a sender out of this one.
   */
  key: string;
  conditions: readonly Condition<HideField>[];
  looksLike: readonly LooksLike[];
  /** Senders left out: a message whose sender passes any of these isn't hidden by this entry. */
  except: readonly Condition<"from">[];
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
  const looksLike = looksLikeList(entry.looks_like);
  if (conditions.length === 0 && looksLike.length === 0) {
    report(at, "a hide entry needs at least one of from, to, subject, labels or looks_like");
  }
  const except = (entry.except ?? []).map(
    (item, i) =>
      compileCondition(
        "from",
        item.from,
        "from" as const,
        true,
        [...at, "except", i, "from"],
        report,
      ).condition,
  );
  return {
    file: source.file,
    line: source.lineOf(at),
    key: hideEntryKey(entry),
    conditions,
    looksLike,
    except,
  };
}

/** An entry's `key`: its `email` mapping as written, less `except`, hashed. */
export function hideEntryKey(email: Readonly<Record<string, unknown>>): string {
  const { except: _, ...rest } = email;
  return canonicalHash(rest);
}

/** `looks_like` takes one label or a list; repeats collapse. */
function looksLikeList(looksLike: HideEmailInput["looks_like"]): LooksLike[] {
  if (looksLike === undefined) return [];
  if (typeof looksLike === "string") return [looksLike];
  return [...new Set(looksLike)];
}
