import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { accountNeed } from "../core/account-needs.ts";
import { accountState, markReconnectRequired } from "../store/accounts.ts";
import {
  deleteClientSecret,
  sealedClientSecret,
  storeClientSecret,
} from "../store/client-secrets.ts";
import {
  type SealedCredential,
  sealedCredential,
  storeSealedCredential,
} from "../store/credentials.ts";
import type { HeelDb } from "../store/db.ts";
import {
  type Credential,
  type CredentialPayload,
  type OAuthPayload,
  parsePayload,
  refreshedPayload,
  toCredential,
} from "./credential.ts";
import { KEY_BYTES, open, SealError, seal } from "./crypto.ts";
import { CURRENT_KEY_VERSION, type MasterKey } from "./key.ts";
import { verifyMasterKey } from "./master-key-check.ts";
import {
  noRefreshers,
  type OAuthTokens,
  type RefresherLookup,
  RefreshUnavailableError,
} from "./refresh.ts";
import { Secret } from "./secret.ts";
import { VaultError } from "./vault-error.ts";

/** Refresh this long before the provider's stated expiry. */
export const DEFAULT_REFRESH_SKEW_MS = 60_000;

export interface VaultOptions {
  refreshers?: RefresherLookup;
  now?: () => Date;
  refreshSkewMs?: number;
  /** Called once an account is marked `reconnect_required`, so its owner can be told. */
  onReconnectRequired?: (accountId: string) => void;
}

/** Pure: the associated data that binds a credential's ciphertext to its row. */
function payloadContext(credentialId: string, accountId: string, keyVersion: number): string {
  return `heel/credential/v1\0${credentialId}\0${accountId}\0${keyVersion}`;
}

/** Pure: the associated data that binds a wrapped data key to its row. */
function dataKeyContext(credentialId: string, keyVersion: number): string {
  return `heel/data-key/v1\0${credentialId}\0${keyVersion}`;
}

/** Pure: what a client secret's seal is bound to, so it opens only for its own account. */
function clientSecretContext(accountId: string): string {
  return `client-secret\0${accountId}`;
}

function expiryOf(payload: CredentialPayload): Date | null {
  if (payload.type !== "oauth" || payload.expiresAt === undefined) return null;
  return new Date(payload.expiresAt);
}

function sealCause(error: unknown): ErrorOptions {
  if (error instanceof SealError) return { cause: error };
  return {};
}

/**
 * Envelope-encrypted credential storage (I-02). Each credential is sealed with
 * its own random data key; the data key is sealed with the master key. Both
 * seals bind the row's identity, so a ciphertext copied onto another account
 * does not open. Plaintext exists only inside a call and only as `Secret`s.
 */
export class Vault {
  readonly #db: HeelDb;
  readonly #key: Buffer;
  readonly #refreshers: RefresherLookup;
  readonly #now: () => Date;
  readonly #skewMs: number;
  readonly #onReconnectRequired: (accountId: string) => void;
  /** One refresh in flight per account; concurrent callers share it. */
  readonly #inflight = new Map<string, Promise<Secret>>();

  private constructor(db: HeelDb, key: Buffer, options: VaultOptions) {
    this.#db = db;
    this.#key = key;
    this.#refreshers = options.refreshers ?? noRefreshers;
    this.#now = options.now ?? (() => new Date());
    this.#skewMs = options.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS;
    this.#onReconnectRequired = options.onReconnectRequired ?? (() => {});
  }

  /** Opens the vault, proving the master key is the one this database was sealed with. */
  static open(db: HeelDb, masterKey: MasterKey, options: VaultOptions = {}): Vault {
    if (masterKey.bytes.length !== KEY_BYTES) {
      throw new VaultError("key_mismatch", `the master key must be ${KEY_BYTES} bytes`);
    }
    const vault = new Vault(db, masterKey.bytes, options);
    verifyMasterKey(db, masterKey.bytes, vault.#now);
    return vault;
  }

  /**
   * Seals bytes that aren't a credential (a parked code-mode script) with
   * the master key. `context` binds them to where they're stored, so sealed
   * bytes moved to another row don't open.
   */
  sealBytes(context: string, plaintext: Buffer): Buffer {
    return seal(this.#key, plaintext, `heel:blob:${context}`);
  }

  /** Opens bytes from `sealBytes` with the same `context`; throws if they were changed or moved. */
  openBytes(context: string, sealed: Buffer): Buffer {
    return open(this.#key, sealed, `heel:blob:${context}`);
  }

  /**
   * A stable keyed digest (HMAC-SHA256 under a key derived from the master
   * key): the same bytes give the same digest, and without the master key it
   * can't be checked against a guess.
   */
  digestBytes(context: string, data: Buffer): string {
    const key = Buffer.from(hkdfSync("sha256", this.#key, "", `heel:digest:${context}`, 32));
    return createHmac("sha256", key).update(data).digest("base64url");
  }

  /**
   * Stores (or replaces) an account's credential and marks the account
   * active: storing a fresh credential is what reconnecting means. A
   * refresh passes `activate: false`, as the vault's own refresh does: it
   * keeps an account usable, and never makes one that needs its owner
   * usable again.
   */
  put(accountId: string, payload: CredentialPayload, options: { activate?: boolean } = {}): void {
    const parsed = parsePayload(payload);
    if (!parsed.ok) throw new TypeError(parsed.message);
    const stored = storeSealedCredential(
      this.#db,
      accountId,
      (credentialId) => this.#seal(credentialId, accountId, parsed.payload),
      { activate: options.activate ?? true },
    );
    if (!stored) throw new VaultError("no_credential", `account ${accountId} does not exist`);
  }

  /**
   * Stores (or replaces) the secret of an OAuth client the account's owner
   * registered themselves, sealed and bound to the account (I-02). It never
   * goes in settings; heel sends it only to the server's token endpoint.
   */
  putClientSecret(accountId: string, secret: string): void {
    if (secret === "") throw new TypeError("a client secret can't be empty");
    const plaintext = Buffer.from(secret, "utf8");
    try {
      const sealed = this.sealBytes(clientSecretContext(accountId), plaintext);
      storeClientSecret(this.#db, accountId, sealed, this.#now());
    } finally {
      plaintext.fill(0);
    }
  }

  /** The account's own OAuth client's secret, or null when its client has none. */
  clientSecret(accountId: string): Secret | null {
    const sealed = sealedClientSecret(this.#db, accountId);
    if (sealed === null) return null;
    return new Secret(this.openBytes(clientSecretContext(accountId), sealed).toString("utf8"));
  }

  /** Forgets the account's client secret: its client is now a public one. */
  deleteClientSecret(accountId: string): void {
    deleteClientSecret(this.#db, accountId);
  }

  /** Decrypts an account's credential. */
  get(accountId: string): Credential {
    return toCredential(this.#read(accountId));
  }

  /**
   * The secret to attach to an upstream request. For OAuth credentials this
   * refreshes ahead of expiry, or unconditionally with `force` (an executor's
   * one retry after a 401). A failed refresh marks the account
   * `reconnect_required` and every later call fails closed until the owner
   * reconnects.
   */
  async accessToken(accountId: string, options: { force?: boolean } = {}): Promise<Secret> {
    const account = accountState(this.#db, accountId);
    if (!account) throw new VaultError("no_credential", `account ${accountId} does not exist`);
    const need = accountNeed(account.status);
    if (need !== null) throw new VaultError(need, `account ${accountId} isn't active: ${need}`);
    const payload = this.#read(accountId);
    if (payload.type === "static") return new Secret(payload.value);
    const fresh =
      payload.expiresAt === undefined || payload.expiresAt - this.#skewMs > this.#now().getTime();
    if (fresh && !options.force) return new Secret(payload.accessToken);

    const pending = this.#inflight.get(accountId);
    if (pending) return pending;
    const refresh = this.#refresh(accountId, account.provider, payload).finally(() => {
      this.#inflight.delete(accountId);
    });
    this.#inflight.set(accountId, refresh);
    return refresh;
  }

  async #refresh(accountId: string, provider: string, previous: OAuthPayload): Promise<Secret> {
    const refresher = this.#refreshers(provider, previous.clientId);
    if (!refresher || previous.refreshToken === undefined) {
      this.#markReconnectRequired(accountId);
      throw new VaultError(
        "reconnect_required",
        `account ${accountId}'s access token expired and cannot be refreshed`,
      );
    }
    let tokens: OAuthTokens;
    try {
      tokens = await refresher({
        accountId,
        provider,
        refreshToken: new Secret(previous.refreshToken),
      });
    } catch (error) {
      if (error instanceof RefreshUnavailableError) {
        throw new VaultError(
          "refresh_unavailable",
          `refreshing account ${accountId} failed for now; it stays connected`,
          { cause: error },
        );
      }
      this.#markReconnectRequired(accountId);
      throw new VaultError("reconnect_required", `refreshing account ${accountId} failed`, {
        cause: error,
      });
    }
    const next = parsePayload(refreshedPayload(previous, tokens));
    if (!next.ok) {
      this.#markReconnectRequired(accountId);
      throw new VaultError(
        "reconnect_required",
        `refreshing account ${accountId} returned invalid fields: ${next.fields}`,
      );
    }
    // Persist before handing out the new token: a rotated refresh token that
    // was used but never stored would strand the account.
    const stored = storeSealedCredential(
      this.#db,
      accountId,
      (credentialId) => this.#seal(credentialId, accountId, next.payload),
      { activate: false },
    );
    if (!stored) throw new VaultError("no_credential", `account ${accountId} does not exist`);
    return new Secret(tokens.accessToken);
  }

  /**
   * Marks an account `reconnect_required` from outside the vault: an OAuth
   * MCP server's tokens are refreshed by the MCP SDK, so the vault only
   * hears that they're dead when the SDK says so. Its owner is told, as
   * after a failed refresh here.
   */
  requireReconnect(accountId: string): void {
    this.#markReconnectRequired(accountId);
  }

  #markReconnectRequired(accountId: string): void {
    markReconnectRequired(this.#db, accountId);
    this.#onReconnectRequired(accountId);
  }

  /** Seals a credential for the row `id`; the store writes it. */
  #seal(id: string, accountId: string, payload: CredentialPayload): SealedCredential {
    const keyVersion = CURRENT_KEY_VERSION;
    const dataKey = randomBytes(KEY_BYTES);
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
    try {
      return {
        keyVersion,
        wrappedKey: seal(this.#key, dataKey, dataKeyContext(id, keyVersion)),
        ciphertext: seal(dataKey, plaintext, payloadContext(id, accountId, keyVersion)),
        expiresAt: expiryOf(payload),
        updatedAt: this.#now(),
      };
    } finally {
      dataKey.fill(0);
      plaintext.fill(0);
    }
  }

  #read(accountId: string): CredentialPayload {
    const row = sealedCredential(this.#db, accountId);
    if (!row) throw new VaultError("no_credential", `account ${accountId} has no credential`);
    let dataKey: Buffer | undefined;
    let plaintext: Buffer | undefined;
    try {
      dataKey = open(this.#key, row.wrappedKey, dataKeyContext(row.id, row.keyVersion));
      plaintext = open(dataKey, row.ciphertext, payloadContext(row.id, accountId, row.keyVersion));
      const parsed = parsePayload(JSON.parse(plaintext.toString("utf8")));
      if (!parsed.ok) {
        throw new VaultError(
          "unreadable",
          `account ${accountId}'s credential has invalid fields: ${parsed.fields}`,
        );
      }
      return parsed.payload;
    } catch (error) {
      if (error instanceof VaultError) throw error;
      // SealError carries no detail; a JSON SyntaxError could quote plaintext.
      throw new VaultError(
        "unreadable",
        `account ${accountId}'s credential could not be decrypted`,
        sealCause(error),
      );
    } finally {
      dataKey?.fill(0);
      plaintext?.fill(0);
    }
  }
}
