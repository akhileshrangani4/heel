import { and, count, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb } from "./db.ts";
import { newId } from "./ids.ts";
import { type HiddenVerdict, hiddenMessages, UNJUDGED_ENTRY } from "./schema/hidden.ts";

/**
 * The owner's 30-day log of what heel hid from agents (ADR 0010). Written
 * while a call is filtered, read only on the owner's own pages. Never part
 * of the audit log or its export, and never returned to an agent (I-41).
 */

export const HIDDEN_KEEP_DAYS = 30;

/** Whether a row's entry is the one for messages heel couldn't judge. */
export function isUnjudged(row: { entryFile: string; entryKey: string }): boolean {
  return row.entryFile === UNJUDGED_ENTRY.file && row.entryKey === UNJUDGED_ENTRY.key;
}
const DAY_MS = 24 * 60 * 60 * 1000;

function cutoff(now: Date): Date {
  return new Date(now.getTime() - HIDDEN_KEEP_DAYS * DAY_MS);
}

export interface HiddenRecord {
  orgId: string;
  ownerId: string;
  accountId: string;
  /** The entry that hid it; null when heel couldn't judge the message. */
  entry: { file: string; key: string; line: number } | null;
  verdict: HiddenVerdict;
  messageId: string | null;
  /**
   * HTTP accounts only: seals `{ from, subject }` with the vault key, bound
   * to the row's id and account. Called once, for a new row.
   */
  seal?: (rowId: string) => Buffer;
}

/**
 * Records one hidden message, or moves its time up when heel hid the same
 * message under the same entry before. Rows past 30 days go at the same time.
 */
export function recordHidden(
  db: HeelDb,
  record: HiddenRecord,
  now: Date,
): { ok: true } | Failure<"store_failed"> {
  const id = newId("hiddenMessage");
  const entry = record.entry ?? { ...UNJUDGED_ENTRY, line: null };
  try {
    db.delete(hiddenMessages)
      .where(lt(hiddenMessages.hiddenAt, cutoff(now)))
      .run();
    db.insert(hiddenMessages)
      .values({
        id,
        orgId: record.orgId,
        ownerId: record.ownerId,
        accountId: record.accountId,
        entryFile: entry.file,
        entryKey: entry.key,
        entryLine: entry.line,
        verdict: record.verdict,
        messageId: record.messageId,
        sealed: record.seal?.(id) ?? null,
        hiddenAt: now,
      })
      .onConflictDoUpdate({
        target: [
          hiddenMessages.accountId,
          hiddenMessages.messageId,
          hiddenMessages.entryFile,
          hiddenMessages.entryKey,
        ],
        set: { verdict: record.verdict, entryLine: entry.line, hiddenAt: now },
      })
      .run();
    return { ok: true };
  } catch {
    // What failed may name the row; the caller logs only that it failed.
    return { ok: false, code: "store_failed", message: "could not record a hidden message" };
  }
}

/** Deletes rows past 30 days: at boot, since heel may have been down past their time. */
export function pruneHidden(db: HeelDb, now: Date): number {
  return db
    .delete(hiddenMessages)
    .where(lt(hiddenMessages.hiddenAt, cutoff(now)))
    .run().changes;
}

/** How many messages heel hid from agents in this person's accounts in the last 30 days. */
export function hiddenCount(db: HeelDb, ownerId: string, now: Date): number {
  const row = db
    .select({ n: count() })
    .from(hiddenMessages)
    .where(and(eq(hiddenMessages.ownerId, ownerId), gte(hiddenMessages.hiddenAt, cutoff(now))))
    .get();
  return row?.n ?? 0;
}

/** One row of the log, as the owner's pages read it. */
export interface HiddenRow {
  id: string;
  accountId: string;
  entryFile: string;
  entryKey: string;
  entryLine: number | null;
  verdict: HiddenVerdict;
  messageId: string | null;
  sealed: Buffer | null;
  hiddenAt: Date;
}

/** What heel hid in this person's accounts in the last 30 days, newest first. */
export function hiddenFor(db: HeelDb, ownerId: string, now: Date): HiddenRow[] {
  return db
    .select({
      id: hiddenMessages.id,
      accountId: hiddenMessages.accountId,
      entryFile: hiddenMessages.entryFile,
      entryKey: hiddenMessages.entryKey,
      entryLine: hiddenMessages.entryLine,
      verdict: hiddenMessages.verdict,
      messageId: hiddenMessages.messageId,
      sealed: hiddenMessages.sealed,
      hiddenAt: hiddenMessages.hiddenAt,
    })
    .from(hiddenMessages)
    .where(and(eq(hiddenMessages.ownerId, ownerId), gte(hiddenMessages.hiddenAt, cutoff(now))))
    .orderBy(desc(hiddenMessages.hiddenAt), desc(sql`rowid`))
    .all();
}

/** How many messages each entry hid in this person's accounts in the last 30 days. */
export function hiddenCountsByEntry(
  db: HeelDb,
  ownerId: string,
  now: Date,
): { file: string; key: string; count: number }[] {
  return db
    .select({ file: hiddenMessages.entryFile, key: hiddenMessages.entryKey, count: count() })
    .from(hiddenMessages)
    .where(and(eq(hiddenMessages.ownerId, ownerId), gte(hiddenMessages.hiddenAt, cutoff(now))))
    .groupBy(hiddenMessages.entryFile, hiddenMessages.entryKey)
    .orderBy(hiddenMessages.entryFile, hiddenMessages.entryKey)
    .all();
}
