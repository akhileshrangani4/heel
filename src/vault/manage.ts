import { hasCredential } from "../store/credentials.ts";
import type { HeelDb } from "../store/db.ts";
import { type DeletedAccount, deleteAccount } from "../store/remove-account.ts";
import { ConnectError, requireAccount } from "./connect-error.ts";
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
export function removeAccount(db: HeelDb, orgId: string, alias: string, now: Date): RemovedAccount {
  const row = requireAccount(db, orgId, alias);
  return { alias, accountId: row.id, ...deleteAccount(db, orgId, { id: row.id, alias }, now) };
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
): { alias: string; accountId: string } {
  const row = requireAccount(db, orgId, alias);
  if (vault === null) {
    throw new ConnectError(
      "vault_unavailable",
      "the vault is not open (no master key), so credentials cannot be stored",
    );
  }
  if (hasCredential(db, row.id) && vault.get(row.id).type === "oauth") {
    throw new ConnectError(
      "invalid_settings",
      `"${alias}" signs in with ${row.provider}, so it holds OAuth tokens, not a key; sign in again from the Connections page`,
    );
  }
  vault.put(row.id, credential);
  return { alias, accountId: row.id };
}
