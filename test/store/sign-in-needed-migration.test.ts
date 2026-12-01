import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, openStore } from "../../src/store/db.ts";
import { tempDir } from "../helpers/store.ts";

/**
 * Migration 0041 (issue #394): an account that signs in and never stored a
 * credential was approved but never signed in to, so it reads
 * `sign_in_needed`. One that had a credential, or holds a key, stays
 * `reconnect_required`.
 */

function migrationsThrough(lastTag: string): string {
  const dir = join(tempDir(), "migrations");
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  const journalPath = join(dir, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
  const end = journal.entries.findIndex((entry) => entry.tag === lastTag);
  expect(end).toBeGreaterThanOrEqual(0);
  journal.entries = journal.entries.slice(0, end + 1);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

describe("migration 0041: sign_in_needed", () => {
  it("marks only never-signed-in sign-in accounts", () => {
    const path = join(tempDir(), "heel.db");
    const old = new Database(path);
    old.pragma("foreign_keys = ON");
    migrate(drizzle(old), { migrationsFolder: migrationsThrough("0040_proposal_request") });
    old.prepare("INSERT INTO orgs (id, name, created_at) VALUES ('org', 'default', 0)").run();
    old
      .prepare(
        "INSERT INTO users (id, org_id, name, role, created_at) VALUES ('usr', 'org', 'owner', 'admin', 0)",
      )
      .run();
    const account = old.prepare(
      `INSERT INTO accounts (id, org_id, owner_id, alias, provider, settings, status, created_at)
       VALUES (?, 'org', 'usr', ?, ?, ?, ?, 0)`,
    );
    account.run("a_new_gmail", "gmail-new", "gmail", "{}", "reconnect_required");
    account.run("a_new_mcp", "granola", "mcp:abc", '{"oauth":true}', "reconnect_required");
    account.run("a_old_cal", "calendar", "google-calendar", "{}", "reconnect_required");
    account.run("a_key", "gh", "github", "{}", "reconnect_required");
    account.run("a_plain_mcp", "notes", "mcp:def", '{"oauth":false}', "reconnect_required");
    account.run("a_live", "gmail-live", "gmail", "{}", "active");
    // The calendar signed in once, and its sign-in has since expired.
    old
      .prepare(
        `INSERT INTO credentials (id, org_id, account_id, key_version, wrapped_key, ciphertext, created_at, updated_at)
         VALUES ('cred', 'org', 'a_old_cal', 1, x'00', x'00', 0, 0)`,
      )
      .run();
    old.close();

    const store = openStore(path);
    try {
      expect(store.sqlite.prepare("SELECT id, status FROM accounts ORDER BY id").all()).toEqual([
        { id: "a_key", status: "reconnect_required" },
        { id: "a_live", status: "active" },
        { id: "a_new_gmail", status: "sign_in_needed" },
        { id: "a_new_mcp", status: "sign_in_needed" },
        { id: "a_old_cal", status: "reconnect_required" },
        { id: "a_plain_mcp", status: "reconnect_required" },
      ]);
    } finally {
      store.close();
    }
  });
});
