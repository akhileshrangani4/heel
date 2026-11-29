import { missingSignInSetup, signInSetupFor } from "../definitions/sign-in-setup.ts";
import type { HeelDb } from "../store/db.ts";
import {
  type SharingChanged,
  type SharingRefusal,
  setApprovers,
  shareAccount,
  sharingOf,
  unshareAccount,
} from "../store/sharing.ts";
import { configureAccount } from "../vault/configure.ts";
import { connectAccount, listAccounts } from "../vault/connect.ts";
import { removeAccount, setAccountCredential } from "../vault/manage.ts";
import { type AdminDeps, type AdminMethodHandlers, Refused, resolveOwner } from "./deps.ts";
import type { AdminErrorCode } from "./protocol.ts";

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

const SHARING_REFUSALS: Record<SharingRefusal, AdminErrorCode> = {
  unknown_account: "not_found",
  unknown_user: "not_found",
  invalid: "invalid",
};

/** A sharing change the store refused, as the admin error it answers with. */
function changed(result: SharingChanged): void {
  if (!result.ok) throw new Refused(SHARING_REFUSALS[result.code], result.message);
}

/** An account's sharing, by its alias; refused when there is no such account. */
function sharingNamed(db: HeelDb, orgId: string, alias: string) {
  const found = sharingOf(db, orgId, alias);
  if (!found.ok) throw new Refused("not_found", found.message);
  return found.sharing;
}

/** `heel connect` and `heel account`. */
export function accountMethods(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    "account.connect": (request) => {
      const { provider, alias, owner, credential, url, stdio, oauth, http, cli } = request.params;
      const ownerId = resolveOwner(db, orgId, owner);
      const input = {
        orgId,
        ownerId,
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
      return { ...connected, signIn: signInState(deps, provider) };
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
      // A running server holds whatever it started with; it starts again on its next call.
      deps.onAccountConfigured?.(configured.accountId);
      return configured;
    },
    "account.credential": (request) => {
      const { alias, credential } = request.params;
      const set = setAccountCredential(db, deps.vault, orgId, alias, credential);
      // A local server holds the credential it started with; it starts again on its next call.
      deps.onAccountConfigured?.(set.accountId);
      return set;
    },
    "account.remove": (request) => {
      const removed = removeAccount(db, orgId, request.params.alias, now);
      deps.onAccountConfigured?.(removed.accountId);
      return removed;
    },
    "account.share": (request) => {
      const { alias, kind, name } = request.params;
      changed(shareAccount(db, orgId, alias, { kind, name }, now));
      return sharingNamed(db, orgId, alias);
    },
    "account.unshare": (request) => {
      const { alias, kind, name } = request.params;
      changed(unshareAccount(db, orgId, alias, { kind, name }));
      return sharingNamed(db, orgId, alias);
    },
    "account.approvers": (request) => {
      const { alias, repo, approvers } = request.params;
      changed(setApprovers(db, orgId, alias, repo, approvers, now));
      return sharingNamed(db, orgId, alias);
    },
    "account.sharing": (request) => sharingNamed(db, orgId, request.params.alias),
  } satisfies Partial<AdminMethodHandlers>;
}
