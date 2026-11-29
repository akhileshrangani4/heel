import { randomBytes } from "node:crypto";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import type { MasterKey } from "../../src/vault/key.ts";
import { VaultError, type VaultErrorCode } from "../../src/vault/vault-error.ts";

export function masterKey(): MasterKey {
  return { bytes: randomBytes(KEY_BYTES), source: "test" };
}

export async function codeOf(run: () => unknown): Promise<VaultErrorCode> {
  try {
    await run();
  } catch (error) {
    if (error instanceof VaultError) return error.code;
    throw error;
  }
  throw new Error("expected a VaultError");
}

export const ACCESS = "ya29.a0-plaintext-access-token-7f3c";
export const REFRESH = "1//0g-plaintext-refresh-token-91ab";
