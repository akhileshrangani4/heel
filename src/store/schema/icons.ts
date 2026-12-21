import { sql } from "drizzle-orm";
import { blob, check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { ICON_TYPES, type IconType } from "../../definitions/mcp/icon-bytes.ts";
import { sqlList } from "./columns.ts";
import { accounts } from "./org.ts";

/** Where an account's logo came from: its MCP server's own `icons`, or its website. */
export const ICON_SOURCES = ["server", "site"] as const;
export type IconSource = (typeof ICON_SOURCES)[number];

/**
 * An MCP account's logo, kept inside heel so the Connections page never loads
 * another site's URL. One row per account. A row without bytes records only
 * that heel looked (`checked_at`) and found nothing it would keep, so it
 * doesn't look again for a week.
 */
export const accountIcons = sqliteTable(
  "account_icons",
  {
    accountId: text("account_id")
      .primaryKey()
      .references(() => accounts.id),
    /** The image, checked by its first bytes to be one of ICON_TYPES; null when none was found. */
    bytes: blob("bytes", { mode: "buffer" }),
    mime: text("mime").$type<IconType>(),
    /** sha256 of the bytes, hex: the route's ETag and the page's cache key. */
    digest: text("digest"),
    source: text("source").$type<IconSource>(),
    checkedAt: integer("checked_at", { mode: "timestamp_ms" }).notNull(),
  },
  () => [
    check("account_icons_mime", sql`"mime" IS NULL OR "mime" IN (${sqlList(ICON_TYPES)})`),
    check("account_icons_source", sql`"source" IS NULL OR "source" IN (${sqlList(ICON_SOURCES)})`),
    check("account_icons_whole", sql`("bytes" IS NULL) = ("mime" IS NULL)`),
  ],
);
