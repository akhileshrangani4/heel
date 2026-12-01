import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { Failure } from "../util/result.ts";

export type HeelDb = BetterSQLite3Database;
/** The handle inside `db.transaction((tx) => …)`. */
export type HeelTx = Parameters<Parameters<HeelDb["transaction"]>[0]>[0];
/** Either handle: store functions that take one run inside the caller's transaction too. */
export type HeelQuery = HeelDb | HeelTx;

export interface Store {
  db: HeelDb;
  /** The raw handle, for `BEGIN IMMEDIATE` transactions and pragmas. */
  sqlite: Database.Database;
  close(): void;
}

export const MIGRATIONS_DIR = join(import.meta.dirname, "migrations");

/**
 * Opens (creating if needed) heel's SQLite file and applies migrations.
 *
 * The file is created mode 0600 before SQLite touches it: credentials are
 * encrypted, but approvals and audit rows hold call arguments. SQLite gives
 * its -wal and -shm files the same mode as the database file.
 */
export function openStore(path: string): Store {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    closeSync(openSync(path, "a", 0o600));
  }
  const sqlite = new Database(path);
  try {
    // WAL keeps readers off the writer; FULL sync makes a committed count or
    // audit row survive power loss, not just a process crash (I-04).
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = FULL");
    sqlite.pragma("foreign_keys = ON");
    sqlite.pragma("busy_timeout = 5000");
    const db = drizzle(sqlite);
    migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    return { db, sqlite, close: () => sqlite.close() };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

/**
 * The relying-party id of every passkey in the database at `path`, read
 * without opening heel's store: read-only, no migrations. A failure when the
 * file can't be read as heel's database, with SQLite's reason.
 */
export function passkeyRpIdsIn(
  path: string,
): { ok: true; rpIds: (string | null)[] } | Failure<"database_unreadable"> {
  try {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      const rows = db.prepare("SELECT rp_id AS rpId FROM passkeys").all() as {
        rpId: string | null;
      }[];
      return { ok: true, rpIds: rows.map((row) => row.rpId) };
    } finally {
      db.close();
    }
  } catch (error) {
    return { ok: false, code: "database_unreadable", message: errorText(error) };
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

const MAX_CAUSE_DEPTH = 5;

/**
 * Pure: SQLite's result code when an error, or one of its causes, came
 * from the database itself (a read-only file, a full disk, a missing
 * table), or null when it didn't.
 */
export function sqliteErrorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    if (current instanceof Database.SqliteError) return current.code;
    current = current.cause;
  }
  return null;
}
