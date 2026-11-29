import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { findAccount } from "../../src/store/directory.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { testStore } from "../helpers/store.ts";

/** A vault and a way to connect local MCP servers, for the credential host tests. */

export const FIXTURE = fileURLToPath(new URL("../fixtures/mcp/stdio-server.ts", import.meta.url));

export const STDIO = {
  command: "/usr/bin/node",
  args: ["server.js"],
  egress: ["api.notes.example", "cdn.notes.example:8443"],
  credentialEnv: "NOTES_TOKEN",
  mounts: [],
};

export function setUp() {
  const t = testStore();
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  const connect = (alias: string, stdio: Record<string, unknown>) =>
    connectAccount(
      t.db,
      vault,
      {
        orgId: t.orgId,
        ownerId: t.ownerId,
        provider: "mcp",
        alias,
        stdio: { ...STDIO, ...stdio },
        credential: { type: "static", value: "notes-token-0123" },
      },
      new Date(),
    );
  // A server connected before heel refused env delivery: its settings exactly as heel stored them then.
  const legacy = (alias: string) => {
    connect(alias, { credentialDelivery: "env" });
    const { credentialDelivery: _, ...settings } =
      findAccount(t.db, t.orgId, alias)?.settings ?? {};
    t.db.update(accounts).set({ settings }).where(eq(accounts.alias, alias)).run();
  };
  return { t, vault, connect, legacy };
}
