import { hasCredential } from "../store/credentials.ts";
import type { HeelDb } from "../store/db.ts";
import { type DeletedAccount, deleteAccount } from "../store/remove-account.ts";
import { accountNamed, type ConnectFailure } from "./connect-error.ts";
import type { CredentialPayload } from "./credential.ts";
import type { Vault } from "./vault.ts";

/**
 * `heel account remove` and `heel account set <alias> --credential-stdin`:
 * the two account changes that don't need the provider's sign-in again.
 */

export interface RemovedAccount extends DeletedAccount {
  alias: string;
  accountId: string;
}

/**
 * Deletes an account, its stored credential, and who it is shared with and
 * decided by. Anything that would otherwise carry over to a new account
 * connected later under the same alias ends here: pending approvals expire,
 * and standing approvals and grants that name the alias are revoked. The
 * audit log keeps its rows; they record what happened.
 */
export function removeAccount(
  db: HeelDb,
  orgId: string,
  alias: string,
  now: Date,
): { ok: true; removed: RemovedAccount } | ConnectFailure {
  const named = accountNamed(db, orgId, alias);
  if (!named.ok) return named;
  const { id } = named.account;
  return {
    ok: true,
    removed: { alias, accountId: id, ...deleteAccount(db, orgId, { id, alias }, now) },
  };
}

/**
 * Replaces an account's stored API key or token, keeping every setting.
 * Accounts that sign in through a provider (Gmail, Calendar, Outlook, MCP
 * OAuth) hold OAuth tokens instead: they sign in again from Connections.
 */
export function setAccountCredential(
  db: HeelDb,
  vault: Vault | null,
  orgId: string,
  alias: string,
  credential: CredentialPayload & { type: "static" },
): { ok: true; account: { alias: string; accountId: string } } | ConnectFailure {
  const named = accountNamed(db, orgId, alias);
  if (!named.ok) return named;
  const row = named.account;
  if (vault === null) {
    return {
      ok: false,
      code: "vault_unavailable",
      message: "the vault is not open (no master key), so credentials cannot be stored",
    };
  }
  if (hasCredential(db, row.id) && vault.get(row.id).type === "oauth") {
    return {
      ok: false,
      code: "invalid_settings",
      message: `"${alias}" signs in with ${row.provider}, so it holds OAuth tokens, not a key; sign in again from the Connections page`,
    };
  }
  vault.put(row.id, credential);
  return { ok: true, account: { alias, accountId: row.id } };
}
