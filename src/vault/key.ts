import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, writeSync } from "node:fs";
import { hasErrnoCode } from "../util/errno.ts";
import { openToOthers } from "../util/file-mode.ts";
import type { Failure } from "../util/result.ts";
import { KEY_BYTES } from "./crypto.ts";

/** Environment variable that carries the base64 master key; it beats the key file. */
export const MASTER_KEY_ENV = "HEEL_MASTER_KEY";

/** The master key version new credentials are sealed with. Rotation is not in v0.1. */
export const CURRENT_KEY_VERSION = 1;

/**
 * Why the master key could not be loaded. heel then keeps the agent plane
 * down. The message names the source, never the key.
 */
export type MasterKeyFailure = Failure<"missing" | "malformed" | "insecure_permissions">;

export interface MasterKey {
  /** 32 bytes for AES-256. */
  bytes: Buffer;
  /** Where it came from, for logs: "env" or the file path. */
  source: string;
}

/** Pure: decodes a base64 or base64url key; null unless it is exactly 32 bytes. */
export function decodeMasterKey(text: string): Buffer | null {
  const trimmed = text.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) return null;
  const bytes = Buffer.from(trimmed, "base64");
  if (bytes.length !== KEY_BYTES) return null;
  return bytes;
}

export function encodeMasterKey(bytes: Buffer): string {
  return bytes.toString("base64");
}

/**
 * Loads the master key from `HEEL_MASTER_KEY`, else from `keyFile`. The file
 * must belong to the user heel runs as and be unreadable by anyone else.
 */
export function loadMasterKey(
  env: Readonly<Record<string, string | undefined>>,
  keyFile: string,
): { ok: true; key: MasterKey } | MasterKeyFailure {
  const fromEnv = env[MASTER_KEY_ENV];
  if (fromEnv !== undefined && fromEnv !== "") {
    const bytes = decodeMasterKey(fromEnv);
    if (!bytes) {
      return {
        ok: false,
        code: "malformed",
        message: `${MASTER_KEY_ENV} must be ${KEY_BYTES} bytes, base64-encoded`,
      };
    }
    return { ok: true, key: { bytes, source: "env" } };
  }

  let fd: number;
  try {
    fd = openSync(keyFile, "r");
  } catch (error) {
    if (hasErrnoCode(error, "ENOENT")) {
      return {
        ok: false,
        code: "missing",
        message: `no master key: set ${MASTER_KEY_ENV} or create ${keyFile} with \`heel vault init\``,
      };
    }
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      return {
        ok: false,
        code: "insecure_permissions",
        message: `${keyFile} is not a regular file`,
      };
    }
    const uid = process.getuid?.();
    if (uid !== undefined && stat.uid !== uid) {
      return {
        ok: false,
        code: "insecure_permissions",
        message: `${keyFile} must be owned by the user heel runs as (uid ${uid})`,
      };
    }
    if (openToOthers(stat.mode)) {
      return {
        ok: false,
        code: "insecure_permissions",
        message: `${keyFile} is readable by other users; chmod 600 it`,
      };
    }
    const bytes = decodeMasterKey(readFileSync(fd, "utf8"));
    if (!bytes) {
      return {
        ok: false,
        code: "malformed",
        message: `${keyFile} must hold a ${KEY_BYTES}-byte key, base64-encoded`,
      };
    }
    return { ok: true, key: { bytes, source: keyFile } };
  } finally {
    closeSync(fd);
  }
}

/**
 * Creates a new random key file, mode 0600. Refuses to overwrite: replacing
 * the key would make every stored credential undecryptable.
 */
export function createMasterKeyFile(keyFile: string): void {
  const fd = openSync(keyFile, "wx", 0o600);
  try {
    writeSync(fd, `${encodeMasterKey(randomBytes(KEY_BYTES))}\n`);
  } finally {
    closeSync(fd);
  }
}
