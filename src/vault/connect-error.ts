import type { HeelDb } from "../store/db.ts";
import { type AccountRecord, findAccount } from "../store/directory.ts";
import type { Failure } from "../util/result.ts";

export type ConnectErrorCode =
  | "invalid_alias"
  | "unknown_provider"
  | "invalid_settings"
  | "alias_taken"
  | "not_found"
  | "vault_unavailable";

/** Why an account wasn't connected or changed. Messages name settings, never a credential. */
export type ConnectFailure = Failure<ConnectErrorCode>;

/** The account named `alias` in `orgId`; `not_found` when there is none. */
export function accountNamed(
  db: HeelDb,
  orgId: string,
  alias: string,
): { ok: true; account: AccountRecord } | Failure<"not_found"> {
  const account = findAccount(db, orgId, alias);
  if (account === null) {
    return { ok: false, code: "not_found", message: `no account named "${alias}"` };
  }
  return { ok: true, account };
}
