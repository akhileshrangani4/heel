import { count, eq } from "drizzle-orm";
import type { HeelDb } from "../store/db.ts";
import { credentials, vaultKeys } from "../store/schema/org.ts";
import { open, seal } from "./crypto.ts";
import { CURRENT_KEY_VERSION } from "./key.ts";
import { VaultError } from "./vault-error.ts";

const KEY_CHECK_PLAINTEXT = Buffer.from("heel vault key check", "utf8");

function keyCheckContext(version: number): string {
  return `heel/key-check/v1\0${version}`;
}

/**
 * Proves the master key is the one this database was sealed with. A first
 * open records a key check; a database that already holds credentials but no
 * key check is treated as a mismatch, because accepting an unverified key
 * would only fail later, per call.
 */
export function verifyMasterKey(db: HeelDb, key: Buffer, now: () => Date): void {
  const context = keyCheckContext(CURRENT_KEY_VERSION);
  db.transaction((tx) => {
    const row = tx
      .select({ check: vaultKeys.check })
      .from(vaultKeys)
      .where(eq(vaultKeys.version, CURRENT_KEY_VERSION))
      .get();
    if (row) {
      let opened: Buffer;
      try {
        opened = open(key, row.check, context);
      } catch (error) {
        throw new VaultError(
          "key_mismatch",
          "the master key does not match the one this database was sealed with",
          { cause: error },
        );
      }
      if (!opened.equals(KEY_CHECK_PLAINTEXT)) {
        throw new VaultError("key_mismatch", "the vault key check holds an unexpected value");
      }
      return;
    }
    const stored = tx.select({ n: count() }).from(credentials).get()?.n ?? 0;
    if (stored > 0) {
      throw new VaultError(
        "key_mismatch",
        "credentials exist but the vault key check is missing; refusing to trust this key",
      );
    }
    tx.insert(vaultKeys)
      .values({
        version: CURRENT_KEY_VERSION,
        check: seal(key, KEY_CHECK_PLAINTEXT, context),
        createdAt: now(),
      })
      .run();
  });
}
