import { type ConnectedAccount, connectAccount } from "../../src/vault/connect.ts";

/** `connectAccount` for a test's setup: a refused connect fails the test where it happens. */
export function connected(...args: Parameters<typeof connectAccount>): ConnectedAccount {
  const result = connectAccount(...args);
  if (!result.ok) throw new Error(`connect refused (${result.code}): ${result.message}`);
  return result.account;
}
