import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { IconType } from "../definitions/mcp/icon-bytes.ts";
import type { HeelDb, HeelTx } from "./db.ts";
import { accountIcons, type IconSource } from "./schema/icons.ts";
import { accounts } from "./schema/org.ts";

export type { IconSource } from "./schema/icons.ts";

/**
 * MCP accounts' logos, kept inside heel. Writes happen in the background
 * after a fetch, so each checks the account is still there: one removed in
 * the meantime gets no row.
 */

/** What the page needs to know of an account's icon, without its bytes. */
export interface IconState {
  /** sha256 of the bytes, hex; null when heel found none it keeps. */
  digest: string | null;
  source: IconSource | null;
  checkedAt: Date;
}

function accountExists(tx: HeelTx, accountId: string): boolean {
  return (
    tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).get() !==
    undefined
  );
}

/** Stores an account's icon, replacing any it had. */
export function storeAccountIcon(
  db: HeelDb,
  accountId: string,
  icon: { bytes: Uint8Array; mime: IconType; source: IconSource },
  now: Date,
): void {
  const bytes = Buffer.from(icon.bytes);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const values = { bytes, mime: icon.mime, digest, source: icon.source, checkedAt: now };
  db.transaction((tx) => {
    if (!accountExists(tx, accountId)) return;
    tx.insert(accountIcons)
      .values({ accountId, ...values })
      .onConflictDoUpdate({ target: accountIcons.accountId, set: values })
      .run();
  });
}

/** Records that heel looked for an account's icon now; an icon it already has stays. */
export function markIconChecked(db: HeelDb, accountId: string, now: Date): void {
  db.transaction((tx) => {
    if (!accountExists(tx, accountId)) return;
    tx.insert(accountIcons)
      .values({ accountId, checkedAt: now })
      .onConflictDoUpdate({ target: accountIcons.accountId, set: { checkedAt: now } })
      .run();
  });
}

/** The icon states of these accounts, by account id; an account heel never looked for has none. */
export function iconStates(db: HeelDb, accountIds: readonly string[]): Map<string, IconState> {
  if (accountIds.length === 0) return new Map();
  const rows = db
    .select({
      accountId: accountIcons.accountId,
      digest: accountIcons.digest,
      source: accountIcons.source,
      checkedAt: accountIcons.checkedAt,
    })
    .from(accountIcons)
    .where(inArray(accountIcons.accountId, [...accountIds]))
    .all();
  return new Map(rows.map(({ accountId, ...state }) => [accountId, state]));
}

/** An account's icon bytes, for the human plane to serve; null when it has none. */
export function accountIcon(
  db: HeelDb,
  accountId: string,
): { bytes: Buffer; mime: IconType; digest: string } | null {
  const row = db
    .select({ bytes: accountIcons.bytes, mime: accountIcons.mime, digest: accountIcons.digest })
    .from(accountIcons)
    .where(eq(accountIcons.accountId, accountId))
    .get();
  if (row === undefined || row.bytes === null || row.mime === null || row.digest === null)
    return null;
  return { bytes: row.bytes, mime: row.mime, digest: row.digest };
}
