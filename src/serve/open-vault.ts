import type { HeelConfig } from "../config/resolve.ts";
import type { BuiltInGoogleClient } from "../definitions/google/builtin.ts";
import { googleRefresher } from "../definitions/google/oauth.ts";
import { microsoftRefresher } from "../definitions/microsoft/oauth.ts";
import type { Logger } from "../log.ts";
import type { HeelDb } from "../store/db.ts";
import type { Failure } from "../util/result.ts";
import { loadMasterKey, MasterKeyError } from "../vault/key.ts";
import type { RefresherLookup } from "../vault/refresh.ts";
import { Vault } from "../vault/vault.ts";
import { VaultError } from "../vault/vault-error.ts";
import type { ProviderClients } from "./clients.ts";

export type VaultOpening = { ok: true; vault: Vault } | Failure<"vault_unavailable">;

/** Which OAuth client refreshes an account's tokens, by its provider and issuing client. */
export function refresherLookup(
  providerClients: ProviderClients,
  builtInGoogle: BuiltInGoogleClient | null,
  now: () => Date,
): RefresherLookup {
  return (provider, clientId) => {
    if (provider === "gmail" || provider === "google-calendar") {
      // Tokens refresh with the client that issued them. Tokens without a
      // recorded client predate the built-in one, so they're the operator's.
      if (builtInGoogle !== null && clientId === builtInGoogle.clientId) {
        return googleRefresher(
          { fetch, now },
          { ...builtInGoogle, redirectUri: new URL("http://127.0.0.1") },
        );
      }
      const own = providerClients.google;
      if (own !== null && (clientId === undefined || clientId === own.clientId)) {
        return googleRefresher({ fetch, now }, own);
      }
      return undefined;
    }
    if (provider === "outlook" && providerClients.microsoft !== null) {
      return microsoftRefresher({ fetch, now }, providerClients.microsoft);
    }
    return undefined;
  };
}

/**
 * Loads the master key and proves it against the database. A missing,
 * malformed or wrong key leaves the vault closed, and the caller keeps the
 * agent plane down. Anything else is a fault in heel or the host and aborts
 * the boot.
 */
export function openVault(
  db: HeelDb,
  options: {
    config: HeelConfig;
    env: Readonly<Record<string, string | undefined>>;
    log: Logger;
  },
  now: () => Date,
  refreshers: RefresherLookup,
): VaultOpening {
  try {
    const key = loadMasterKey(options.env, options.config.vault.keyFile);
    const vault = Vault.open(db, key, {
      now,
      refreshers,
      onReconnectRequired: (accountId) =>
        options.log.warn({ accountId }, "account needs reconnecting; its calls are denied"),
    });
    options.log.info({ source: key.source }, "vault open");
    return { ok: true, vault };
  } catch (error) {
    if (error instanceof MasterKeyError || error instanceof VaultError) {
      return { ok: false, code: "vault_unavailable", message: error.message };
    }
    throw error;
  }
}
