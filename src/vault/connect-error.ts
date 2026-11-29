import type { HeelDb } from "../store/db.ts";
import { type AccountRecord, findAccount } from "../store/directory.ts";

export type ConnectErrorCode =
  | "invalid_alias"
  | "unknown_provider"
  | "invalid_settings"
  | "alias_taken"
  | "not_found"
  | "vault_unavailable";

export class ConnectError extends Error {
  override readonly name = "ConnectError";
  readonly code: ConnectErrorCode;
  constructor(code: ConnectErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** The account named `alias` in `orgId`; `not_found` when there is none. */
export function requireAccount(db: HeelDb, orgId: string, alias: string): AccountRecord {
  const account = findAccount(db, orgId, alias);
  if (account === null) throw new ConnectError("not_found", `no account named "${alias}"`);
  return account;
}
