import { sql } from "drizzle-orm";
import { integer } from "drizzle-orm/sqlite-core";

/**
 * heel's SQLite schema, one file per area in this folder, and the column
 * helpers they share. Every row
 * carries `org_id`, and every agent and account carries `owner_id`: v1 has one
 * org per install, but the schema never assumes it.
 *
 * Times are integer milliseconds since the epoch. Ids are prefixed random
 * strings (see ../ids.ts) so they are safe to show and never guessable.
 */

export const createdAt = () => integer("created_at", { mode: "timestamp_ms" }).notNull();

/** SQL list literal for an `IN (…)` check, from a const list of plain identifiers. */
export function sqlList(values: readonly string[]) {
  return sql.raw(values.map((value) => `'${value}'`).join(", "));
}
