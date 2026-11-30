import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { adminCall } from "../../src/admin/client.ts";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import type { AdminRequest, AdminResponse } from "../../src/admin/protocol.ts";
import { type AdminHandler, startAdminServer } from "../../src/admin/server.ts";
import { createLogger, type Logger } from "../../src/log.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { type TestStore, tempDir, testStore } from "../helpers/store.ts";

export const silent = createLogger("silent");

/** Linux unless a test asks for macOS, so the same tests pass on either host. */
export function handlerFor(
  t: TestStore,
  vault: Vault | null = null,
  platform: NodeJS.Platform = "linux",
): AdminHandler {
  return createAdminHandler({
    db: t.db,
    orgId: t.orgId,
    vault,
    version: "test",
    publicUrl: new URL("https://heel.example.com"),
    platform,
  });
}

function vaultFor(t: TestStore, wanted: boolean | undefined): Vault | null {
  if (!wanted) return null;
  return Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
}

export async function serve(
  options: { dir?: string; log?: Logger; vault?: boolean; platform?: NodeJS.Platform } = {},
): Promise<{ t: TestStore; path: string; close: () => Promise<void> }> {
  const t = testStore();
  const dir = options.dir ?? tempDir("heel-sock-");
  const path = join(dir, "admin.sock");
  const vault = vaultFor(t, options.vault);
  const server = await startAdminServer({
    path,
    handle: handlerFor(t, vault, options.platform),
    log: options.log ?? silent,
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await server.close();
  };
  onTestFinished(close);
  return { t, path, close };
}

export async function call(path: string, request: AdminRequest): Promise<AdminResponse> {
  return adminCall(path, request);
}

export function resultOf(response: AdminResponse): unknown {
  if (!response.ok) {
    throw new Error(`expected ok, got ${response.error.code}: ${response.error.message}`);
  }
  return response.result;
}
