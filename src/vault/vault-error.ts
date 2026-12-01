import type { AccountNeed } from "../core/account-needs.ts";

export type VaultErrorCode =
  /** The configured master key is not the one this database was sealed with. */
  | "key_mismatch"
  /** The account has no stored credential. */
  | "no_credential"
  /** The stored credential failed to open or parse. */
  | "unreadable"
  /** The account isn't active, or its refresh failed: its owner must sign in or reconnect. */
  | AccountNeed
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
