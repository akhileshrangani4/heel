import { existsSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { credentials, vaultKeys } from "../../src/store/schema/org.ts";
import { Vault } from "../../src/vault/vault.ts";
import { addAccount, reopen, testStore } from "../helpers/store.ts";
import { ACCESS, codeOf, masterKey, REFRESH } from "./helpers.ts";

/** Every byte SQLite may have written: the main file plus its WAL. */
function databaseBytes(path: string): Buffer {
  const parts = [readFileSync(path)];
  if (existsSync(`${path}-wal`)) parts.push(readFileSync(`${path}-wal`));
  return Buffer.concat(parts);
}

describe("Vault storage", () => {
  it("I-02: credentials are encrypted at rest", () => {
    const t = testStore();
    const key = masterKey();
    const vault = Vault.open(t.db, key);
    const accountId = addAccount(t, "gmail-work", "gmail");
    vault.put(accountId, { type: "oauth", accessToken: ACCESS, refreshToken: REFRESH });

    const row = t.db.select().from(credentials).where(eq(credentials.accountId, accountId)).get();
    expect(row).toBeDefined();
    expect(row?.ciphertext.includes(Buffer.from(ACCESS))).toBe(false);

    const bytes = databaseBytes(t.path);
    expect(bytes.includes(Buffer.from(ACCESS))).toBe(false);
    expect(bytes.includes(Buffer.from(REFRESH))).toBe(false);
    expect(bytes.includes(key.bytes)).toBe(false);

    const credential = vault.get(accountId);
    expect(credential.type).toBe("oauth");
    if (credential.type !== "oauth") return;
    expect(credential.accessToken.reveal()).toBe(ACCESS);
    expect(credential.refreshToken?.reveal()).toBe(REFRESH);
  });

  it("stores static credentials and replaces them in place", () => {
    const t = testStore();
    const vault = Vault.open(t.db, masterKey());
    const accountId = addAccount(t, "linear", "linear");
    vault.put(accountId, { type: "static", value: "lin_api_one" });
    vault.put(accountId, { type: "static", value: "lin_api_two" });
    const credential = vault.get(accountId);
    expect(credential.type === "static" && credential.value.reveal()).toBe("lin_api_two");
    expect(t.db.select().from(credentials).all()).toHaveLength(1);
  });

  it("survives a restart with the same key", () => {
    const t = testStore();
    const key = masterKey();
    const accountId = addAccount(t, "github", "github");
    Vault.open(t.db, key).put(accountId, { type: "static", value: "ghp_example" });

    const after = reopen(t);
    const credential = Vault.open(after.db, key).get(accountId);
    expect(credential.type === "static" && credential.value.reveal()).toBe("ghp_example");
  });

  it("refuses a different master key at open", async () => {
    const t = testStore();
    const accountId = addAccount(t, "github", "github");
    Vault.open(t.db, masterKey()).put(accountId, { type: "static", value: "ghp_example" });
    expect(await codeOf(() => Vault.open(t.db, masterKey()))).toBe("key_mismatch");
  });

  it("refuses to trust a key when credentials exist but the key check is gone", async () => {
    const t = testStore();
    const key = masterKey();
    const accountId = addAccount(t, "github", "github");
    Vault.open(t.db, key).put(accountId, { type: "static", value: "ghp_example" });
    t.db.delete(vaultKeys).run();
    expect(await codeOf(() => Vault.open(t.db, key))).toBe("key_mismatch");
  });

  it("refuses a ciphertext moved onto another account", async () => {
    const t = testStore();
    const vault = Vault.open(t.db, masterKey());
    const victim = addAccount(t, "gmail-work", "gmail");
    const other = addAccount(t, "gmail-personal", "gmail");
    vault.put(victim, { type: "static", value: "victim-secret" });
    vault.put(other, { type: "static", value: "other-secret" });

    const stolen = t.db.select().from(credentials).where(eq(credentials.accountId, victim)).get();
    if (!stolen) throw new Error("victim credential missing");
    t.db
      .update(credentials)
      .set({ ciphertext: stolen.ciphertext, wrappedKey: stolen.wrappedKey })
      .where(eq(credentials.accountId, other))
      .run();

    expect(await codeOf(() => vault.get(other))).toBe("unreadable");
  });

  it("reports a missing credential and a missing account", async () => {
    const t = testStore();
    const vault = Vault.open(t.db, masterKey());
    const accountId = addAccount(t, "notion", "notion");
    expect(await codeOf(() => vault.get(accountId))).toBe("no_credential");
    expect(await codeOf(() => vault.put("acc_missing", { type: "static", value: "x" }))).toBe(
      "no_credential",
    );
  });

  it("rejects an invalid payload without echoing it", () => {
    const t = testStore();
    const vault = Vault.open(t.db, masterKey());
    const accountId = addAccount(t, "notion", "notion");
    const payload = { type: "static", value: "secret_ntn_123", extra: "secret_ntn_456" };
    try {
      vault.put(accountId, payload as never);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("secret_ntn_");
    }
  });
});
