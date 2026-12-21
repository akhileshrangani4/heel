import { listedAccounts } from "../core/rules/tool-names.ts";
import { binaryMissingMessage, binaryState } from "../definitions/cli/binary.ts";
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
import { setCliBinary } from "../vault/cli-binary.ts";
import { configureAccount } from "../vault/configure.ts";
import { type AccountSummary, connectAccount, listAccounts } from "../vault/connect.ts";
import type { ConnectErrorCode, ConnectFailure } from "../vault/connect-error.ts";
import { removeAccount, setAccountCredential } from "../vault/manage.ts";
import { type AdminDeps, type AdminMethodHandlers, type Refusal, resolveOwner } from "./deps.ts";
import type { AdminErrorCode } from "./protocol.ts";
import { envDeliveryRefusal, sandboxRefusal } from "./sandbox-state.ts";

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

const SHARING_REFUSALS: Record<SharingRefusal, AdminErrorCode> = {
  unknown_account: "not_found",
  unknown_user: "not_found",
  invalid: "invalid",
};

/** An account's sharing, by its alias; refused when there is no such account. */
function sharingNamed(db: HeelDb, orgId: string, alias: string) {
  const found = sharingOf(db, orgId, alias);
  if (!found.ok) return { ok: false as const, code: "not_found" as const, message: found.message };
  return found.sharing;
}

/** A sharing change, answered with the account's sharing after it, or the store's refusal. */
function afterChange(db: HeelDb, orgId: string, alias: string, result: SharingChanged) {
  if (!result.ok) {
    return { ok: false as const, code: SHARING_REFUSALS[result.code], message: result.message };
  }
  return sharingNamed(db, orgId, alias);
}

/**
 * An account as `heel account list` and `heel status` show it: a CLI account
 * whose binary is gone (an upgrade removed it) carries the fix, so the owner
 * sees it before an agent's call is refused for it.
 */
function withBinaryState(account: AccountSummary) {
  let binaryMissing: string | null = null;
  if (account.cli !== null && binaryState(account.cli.bin) !== "ok") {
    binaryMissing = binaryMissingMessage(account.alias, account.cli.command, account.cli.bin);
  }
  return { ...account, binaryMissing };
}

/** `heel connect` and `heel account`. */
export function accountMethods(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    "account.connect": (request) => {
      const { provider, alias, owner, credential, url, stdio, oauth, oauthClient, http, cli } =
        request.params;
      const resolved = resolveOwner(db, orgId, owner);
      if (!resolved.ok) return resolved;
      const unsandboxed = sandboxRefusal(deps, cli !== undefined || stdio !== undefined);
      if (unsandboxed !== null) return unsandboxed;
      const platform = deps.platform ?? process.platform;
      const inEnv = envDeliveryRefusal(platform, cli) ?? envDeliveryRefusal(platform, stdio);
      if (inEnv !== null) return inEnv;
      const input = {
        platform,
        orgId,
        ownerId: resolved.ownerId,
        provider,
        alias,
        ...(credential !== undefined && { credential }),
        ...(url !== undefined && { url }),
        ...(stdio !== undefined && { stdio }),
        ...(oauth !== undefined && { oauth }),
        ...(oauthClient !== undefined && { oauthClient }),
        ...(http !== undefined && { http }),
        ...(cli !== undefined && { cli }),
      };
      const connected = connectAccount(db, deps.vault, input, now);
      if (!connected.ok) return refusalOf(connected);
      deps.onAccountConnected?.(connected.account.accountId);
      return { ...connected.account, signIn: signInState(deps, provider) };
    },
    "account.list": () => listAccounts(db, orgId).map(withBinaryState),
    "account.tools": () =>
      listedAccounts(listAccounts(db, orgId), deps.listedTools ?? (() => null)),
    "account.configure": (request) => {
      const { alias, credentialHosts, credentialAuth, credentialDelivery, credential } =
        request.params;
      // The account's own variable is checked when it runs; asking for env is enough to refuse here.
      const platform = deps.platform ?? process.platform;
      const inEnv = envDeliveryRefusal(platform, {
        credentialEnv: "",
        credentialHosts,
        credentialDelivery: credentialDelivery ?? null,
      });
      if (inEnv !== null) return inEnv;
      const configured = configureAccount(db, deps.vault, orgId, alias, {
        platform,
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
    "account.bin": (request) => {
      const { alias, bin } = request.params;
      const set = setCliBinary(db, orgId, alias, bin);
      if (!set.ok) return refusalOf(set);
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
      return afterChange(db, orgId, alias, shareAccount(db, orgId, alias, { kind, name }, now));
    },
    "account.unshare": (request) => {
      const { alias, kind, name } = request.params;
      return afterChange(db, orgId, alias, unshareAccount(db, orgId, alias, { kind, name }));
    },
    "account.approvers": (request) => {
      const { alias, repo, approvers } = request.params;
      const set = setApprovers(db, orgId, alias, repo, approvers, now);
      return afterChange(db, orgId, alias, set);
    },
    "account.sharing": (request) => sharingNamed(db, orgId, request.params.alias),
  } satisfies Partial<AdminMethodHandlers>;
}
