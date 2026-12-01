export type VaultErrorCode =
  /** The configured master key is not the one this database was sealed with. */
  | "key_mismatch"
  /** The account has no stored credential. */
  | "no_credential"
  /** The stored credential failed to open or parse. */
  | "unreadable"
  /** Its owner hasn't signed in to the account yet. */
  | "sign_in_needed"
  /** Refresh failed or the grant was revoked; the owner must reconnect. */
  | "reconnect_required"
  /** The provider couldn't be reached to refresh; the account is unchanged. */
  | "refresh_unavailable";

/** Messages name the account, never a credential value. */
export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "VaultError";
    this.code = code;
  }
}
