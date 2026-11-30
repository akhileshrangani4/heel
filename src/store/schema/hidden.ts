import { sql } from "drizzle-orm";
import {
  blob,
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sqlList } from "./columns.ts";
import { accounts, orgs, users } from "./org.ts";

/**
 * What heel hid from agents, kept 30 days for the account's owner (ADR 0010).
 * No mail content: the message id, which entry hid it and how sure heel was.
 * Sender and subject are fetched live when the owner looks, except on HTTP
 * accounts, which heel can't look a message up in: there they are sealed
 * with the vault key.
 */

export const HIDDEN_VERDICTS = ["matched", "uncertain"] as const;
export type HiddenVerdict = (typeof HIDDEN_VERDICTS)[number];

/** `entry_file` and `entry_key` for a message heel couldn't judge, so no entry hid it. */
export const UNJUDGED_ENTRY = { file: "", key: "unjudged" } as const;

export const hiddenMessages = sqliteTable(
  "hidden_messages",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    /** The account's owner, who alone may see this row. */
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    /** The rules file the entry is in: `rules/alice.yaml` or `org-rules.yaml`. */
    entryFile: text("entry_file").notNull(),
    /** The entry's key (CompiledHideEntry.key). */
    entryKey: text("entry_key").notNull(),
    /** Where the entry was when it hid the message; a hint, since lines move. */
    entryLine: integer("entry_line"),
    verdict: text("verdict", { enum: HIDDEN_VERDICTS }).notNull(),
    /** The provider's id; null when heel couldn't read one. */
    messageId: text("message_id"),
    /** HTTP accounts only: `{ from, subject }` sealed with the vault key. */
    sealed: blob("sealed", { mode: "buffer" }),
    /** The last time heel hid it. */
    hiddenAt: integer("hidden_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("hidden_messages_once").on(t.accountId, t.messageId, t.entryFile, t.entryKey),
    index("hidden_messages_owner_at").on(t.ownerId, t.hiddenAt),
    index("hidden_messages_at").on(t.hiddenAt),
    check("hidden_messages_verdict", sql`"verdict" IN (${sqlList(HIDDEN_VERDICTS)})`),
  ],
);
