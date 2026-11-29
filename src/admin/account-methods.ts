import { missingSignInSetup, signInSetupFor } from "../definitions/sign-in-setup.ts";
import { setApprovers, shareAccount, sharingOf, unshareAccount } from "../store/sharing.ts";
import { configureAccount } from "../vault/configure.ts";
import { connectAccount, listAccounts } from "../vault/connect.ts";
import type { ConnectErrorCode, ConnectFailure } from "../vault/connect-error.ts";
import { removeAccount, setAccountCredential } from "../vault/manage.ts";
import { type AdminDeps, type AdminMethodHandlers, type Refusal, resolveOwner } from "./deps.ts";
import type { AdminErrorCode } from "./protocol.ts";

const CONNECT_ERROR_CODES: Record<ConnectErrorCode, AdminErrorCode> = {
  invalid_alias: "invalid",
  unknown_provider: "invalid",
  invalid_settings: "invalid",
  alias_taken: "conflict",
  not_found: "not_found",
  vault_unavailable: "vault_unavailable",
};

/** A connect or account change heel refused, as the admin socket answers it. */
function refusalOf(failure: ConnectFailure): Refusal {
  return { ok: false, code: CONNECT_ERROR_CODES[failure.code], message: failure.message };
}

/**
 * Gmail, Calendar and Outlook sign in from the Connections page, which needs
 * the operator's own client: whether that's possible yet. Null for other
 * providers, and while the vault is closed, when nobody can sign in at all.
 */
function signInState(deps: AdminDeps, provider: string): "ready" | "needs_setup" | null {
  if (deps.signIns === undefined || deps.vault === null || signInSetupFor(provider) === null) {
    return null;
  }
  if (missingSignInSetup(provider, deps.signIns) === null) return "ready";
  return "needs_setup";
}

/** `heel connect` and `heel account`. */
export function accountMethods(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    "account.connect": (request) => {
      const { provider, alias, owner, credential, url, stdio, oauth, http, cli } = request.params;
      const resolved = resolveOwner(db, orgId, owner);
      if (!resolved.ok) return resolved;
      const input = {
        orgId,
        ownerId: resolved.ownerId,
        provider,
        alias,
        ...(credential !== undefined && { credential }),
        ...(url !== undefined && { url }),
        ...(stdio !== undefined && { stdio }),
        ...(oauth !== undefined && { oauth }),
        ...(http !== undefined && { http }),
        ...(cli !== undefined && { cli }),
      };
      const connected = connectAccount(db, deps.vault, input, now);
      if (!connected.ok) return refusalOf(connected);
      return { ...connected.account, signIn: signInState(deps, provider) };
    },
    "account.list": () => listAccounts(db, orgId),
    "account.configure": (request) => {
      const { alias, credentialHosts, credentialAuth, credentialDelivery, credential } =
        request.params;
      const configured = configureAccount(db, deps.vault, orgId, alias, {
        credentialHosts,
        credentialAuth,
        credentialDelivery,
        credential,
      });
      if (!configured.ok) return refusalOf(configured);
      // A running server holds whatever it started with; it starts again on its next call.
      deps.onAccountConfigured?.(configured.configured.accountId);
      return configured.configured;
    },
    "account.credential": (request) => {
      const { alias, credential } = request.params;
      const set = setAccountCredential(db, deps.vault, orgId, alias, credential);
      if (!set.ok) return refusalOf(set);
      // A local server holds the credential it started with; it starts again on its next call.
      deps.onAccountConfigured?.(set.account.accountId);
      return set.account;
    },
    "account.remove": (request) => {
      const removed = removeAccount(db, orgId, request.params.alias, now);
      if (!removed.ok) return refusalOf(removed);
      deps.onAccountConfigured?.(removed.removed.accountId);
      return removed.removed;
    },
    "account.share": (request) => {
      const { alias, kind, name } = request.params;
      shareAccount(db, orgId, alias, { kind, name }, now);
      return sharingOf(db, orgId, alias);
    },
    "account.unshare": (request) => {
      const { alias, kind, name } = request.params;
      unshareAccount(db, orgId, alias, { kind, name });
      return sharingOf(db, orgId, alias);
    },
    "account.approvers": (request) => {
      const { alias, repo, approvers } = request.params;
      setApprovers(db, orgId, alias, repo, approvers, now);
      return sharingOf(db, orgId, alias);
    },
    "account.sharing": (request) => sharingOf(db, orgId, request.params.alias),
  } satisfies Partial<AdminMethodHandlers>;
}
