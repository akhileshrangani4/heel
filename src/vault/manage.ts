import { upstreamSettings } from "../definitions/mcp/settings.ts";
import { accountSettings, setAccountSettings } from "../store/accounts.ts";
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

/** The longest client id and secret heel takes; real ones are far shorter. */
export const MAX_CLIENT_ID_CHARS = 512;
export const MAX_CLIENT_SECRET_CHARS = 4_096;

/** Pure: why text can't be an OAuth client id, or null. Printable, no spaces. */
export function clientIdProblem(clientId: string): string | null {
  if (clientId === "") return "Enter the app's client id.";
  if (clientId.length > MAX_CLIENT_ID_CHARS) return "That client id is too long.";
  if (/[\s\p{Cc}]/u.test(clientId)) return "A client id has no spaces or line breaks.";
  return null;
}

/** What happens to an own client's secret: a new one, none (a public app), or the stored one kept. */
export type ClientSecretChange =
  | { kind: "set"; value: string }
  | { kind: "none" }
  | { kind: "keep" };

/**
 * Sets, replaces or clears the OAuth app a remote MCP account signs in
 * through. With a client, the account uses the owner's own app: its id goes
 * in the settings, marked as the owner's, its secret (if any) is sealed in
 * the vault (I-02). With null, heel goes back to registering itself, and
 * any secret is deleted.
 *
 * Saving the same app with the secret kept changes nothing. A new secret for
 * the same app keeps the account signed in: its tokens were issued to that
 * app. Another app, or none, needs signing in again, since the account's
 * tokens came from the old one and won't refresh with the new; an account
 * that never signed in stays as it was. A kept secret goes only with the app
 * it was stored for.
 */
export function setOwnClient(
  db: HeelDb,
  vault: Vault | null,
  accountId: string,
  client: { clientId: string; secret: ClientSecretChange } | null,
): { ok: true } | ConnectFailure {
  if (vault === null) {
    return {
      ok: false,
      code: "vault_unavailable",
      message: "the vault is not open (no master key), so a client secret cannot be stored",
    };
  }
  const upstream = upstreamSettings(accountSettings(db, accountId) ?? {});
  if (upstream?.transport !== "http" || !upstream.oauth) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "only a remote MCP server that signs in with OAuth takes an OAuth app",
    };
  }
  let current: string | null = null;
  if (upstream.oauthClient?.source === "owner") current = upstream.oauthClient.client_id;
  const sameApp = client !== null && client.clientId === current;
  if (sameApp && client.secret.kind === "keep") return { ok: true };
  if (!sameApp) {
    const kept = Object.fromEntries(
      Object.entries(upstream).filter(
        ([key]) => key !== "oauthClient" && key !== "identityClientId",
      ),
    );
    if (client !== null) kept["oauthClient"] = { client_id: client.clientId, source: "owner" };
    setAccountSettings(db, accountId, kept);
  }
  if (client?.secret.kind === "set") vault.putClientSecret(accountId, client.secret.value);
  else if (client?.secret.kind !== "keep" || !sameApp) vault.deleteClientSecret(accountId);
  if (!sameApp && hasCredential(db, accountId)) vault.requireReconnect(accountId);
  return { ok: true };
}
