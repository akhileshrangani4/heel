import type { LooksLikeCategory, LooksLikeMessage, LooksLikeVerdict } from "./lookslike/types.ts";
import type { FieldValue } from "./rules/facts.ts";
import type { CompiledHideEntry, HideField } from "./rules/hide-entry.ts";
import { allOf, evalCondition, type Outcome } from "./rules/match.ts";

/**
 * Whether one message is hidden from agents. Pure: the
 * `looks_like` judge is passed in, so this module never loads a model or
 * reads a clock.
 *
 * - Keys inside one entry are ANDed; a message matching any entry is hidden.
 * - `from`, `to`, `subject` and `labels` are plain checks, as in rules.
 * - `looks_like` is judged per message. A `match` or an `uncertain` verdict
 *   both satisfy it, because hiding fails closed (I-44): an unsure, slow,
 *   missing or failing classifier hides the message.
 * - It can only ever add to what is hidden (I-43): nothing here unhides.
 *   `except` is the owner's own rule, not a verdict: an entry leaves out a
 *   sender only when the sender plainly passes an `except` item. A sender
 *   heel can't parse is never left out.
 * - A message with no body read, or one heel couldn't read (encrypted,
 *   image-only, undecodable), hides under any `looks_like` entry before the
 *   judge is asked.
 * - An address heel can't parse makes the entry undecidable, which also
 *   hides the message, the same fail-closed way.
 */

/** One message as the hide path sees it. Nothing here leaves heel. */
export interface HideCandidate {
  /** The message's id at its provider; null when heel can't read one (an HTTP mapping without `id`). */
  id: string | null;
  from: string | null;
  /** To, Cc and Bcc together. */
  to: readonly string[];
  subject: string | null;
  /** Label or folder names (not ids). */
  labels: readonly string[];
  /** Needed only when an entry uses `looks_like`; see `needsBody`. */
  body?: Pick<LooksLikeMessage, "body" | "bodyFormat" | "unreadable">;
}

/** Judges one message for some `looks_like` categories. Must not throw. */
export type LooksLikeJudge = (
  message: LooksLikeMessage,
  categories: readonly LooksLikeCategory[],
) => LooksLikeVerdict;

/** Why a message is hidden, for the metric (I-44); never shown to the agent. */
export type HideReason =
  /** Its plain checks matched an entry (and any `looks_like` said match). */
  | "matched"
  /** An entry hinged on a `looks_like` that wasn't sure, so it fails closed. */
  | "uncertain"
  /** An address in the message didn't parse, so the entry couldn't be decided. */
  | "unparseable";

/** The hide entry that hid a message: its file, line and `key` (see CompiledHideEntry). */
export interface HideEntryRef {
  file: string;
  line: number;
  key: string;
}

export type HideVerdict =
  | { hidden: false }
  | { hidden: true; reason: HideReason; entry: HideEntryRef };

/**
 * What heel learns about one hidden message, for the owner's 30-day log.
 * `entry` is null when heel couldn't judge the message at all (a field it
 * needs is missing), which hides it under no entry in particular.
 */
export interface HiddenMessage {
  id: string | null;
  reason: HideReason;
  entry: HideEntryRef | null;
  /** Null when heel couldn't judge the message. */
  candidate: HideCandidate | null;
}

/** Whether any entry needs the message body: only `looks_like` does. Callers skip body reads otherwise. */
export function needsBody(entries: readonly CompiledHideEntry[]): boolean {
  return entries.some((entry) => entry.looksLike.length > 0);
}

function fieldValue(candidate: HideCandidate, field: HideField): FieldValue {
  switch (field) {
    case "from":
      if (candidate.from === null) return { kind: "absent" };
      return { kind: "single", value: candidate.from };
    case "subject":
      if (candidate.subject === null) return { kind: "absent" };
      return { kind: "single", value: candidate.subject };
    case "to":
      return { kind: "list", values: candidate.to };
    case "labels":
      return { kind: "list", values: candidate.labels };
  }
}

function looksLikeOutcome(
  entry: CompiledHideEntry,
  candidate: HideCandidate,
  judge: LooksLikeJudge,
): { outcome: Outcome; uncertain: boolean } {
  if (entry.looksLike.length === 0) return { outcome: true, uncertain: false };
  // Unreadable mail hides before any judge sees it.
  if (candidate.body === undefined || candidate.body.unreadable !== undefined) {
    return { outcome: true, uncertain: true };
  }
  const verdict = judge(
    {
      subject: candidate.subject ?? "",
      from: candidate.from ?? "",
      body: candidate.body.body,
      bodyFormat: candidate.body.bodyFormat,
    },
    entry.looksLike,
  );
  return { outcome: verdict !== "no_match", uncertain: verdict === "uncertain" };
}

/** Whether the sender passes one of the entry's `except` items. Only a plain `true` leaves it out. */
function excepted(entry: CompiledHideEntry, candidate: HideCandidate): boolean {
  const from = fieldValue(candidate, "from");
  return entry.except.some((condition) => evalCondition(condition, from) === true);
}

export function hideVerdict(
  entries: readonly CompiledHideEntry[],
  candidate: HideCandidate,
  judge: LooksLikeJudge,
): HideVerdict {
  for (const entry of entries) {
    const plain = allOf(
      entry.conditions.map((condition) =>
        evalCondition(condition, fieldValue(candidate, condition.field)),
      ),
    );
    if (plain === false) continue;
    if (excepted(entry, candidate)) continue;
    const at = { file: entry.file, line: entry.line, key: entry.key };
    if (plain === "unparseable") return { hidden: true, reason: "unparseable", entry: at };
    const looks = looksLikeOutcome(entry, candidate, judge);
    if (looks.outcome === false) continue;
    if (looks.uncertain) return { hidden: true, reason: "uncertain", entry: at };
    return { hidden: true, reason: "matched", entry: at };
  }
  return { hidden: false };
}

/**
 * One call's view of hiding, built by the pipeline from the account's
 * entries, the `looks_like` judge and the owner's log of what was hidden. Definitions use it to
 * filter results and to refuse calls aimed at a hidden message; they never
 * see the judge or the counts.
 */
export interface Hiding {
  readonly entries: readonly CompiledHideEntry[];
  /** Whether candidates need a body: false means skip the body read entirely. */
  readonly needsBody: boolean;
  isHidden(candidate: HideCandidate): boolean;
  /** A message heel can't judge (a field hiding needs is missing): hidden, failing closed. */
  unjudged(id: string | null): true;
}

/** A judge for when no classifier is wired in: every `looks_like` hides (I-44). */
export const UNSURE_JUDGE: LooksLikeJudge = () => "uncertain";

export function hidingFor(
  entries: readonly CompiledHideEntry[],
  judge: LooksLikeJudge,
  onHidden: (hidden: HiddenMessage) => void = () => {},
): Hiding {
  return {
    entries,
    needsBody: needsBody(entries),
    isHidden(candidate) {
      const verdict = hideVerdict(entries, candidate, judge);
      if (verdict.hidden) {
        onHidden({ id: candidate.id, reason: verdict.reason, entry: verdict.entry, candidate });
      }
      return verdict.hidden;
    },
    unjudged(id) {
      onHidden({ id, reason: "uncertain", entry: null, candidate: null });
      return true;
    },
  };
}
