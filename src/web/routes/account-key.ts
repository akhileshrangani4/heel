import { upstreamSettings } from "../../definitions/mcp/settings.ts";
import { needsKey } from "../../requests/connection.ts";
import { accountSettings } from "../../store/accounts.ts";
import { hasCredential } from "../../store/credentials.ts";
import type { HeelDb } from "../../store/db.ts";
import { isMcpProvider } from "../../vault/providers.ts";

/**
 * Whether an account holds a key its owner can replace from the web app: a
 * built-in key service (GitHub, Stripe), or an MCP server connected with a
 * key (`--credential-stdin`) rather than an OAuth sign-in. heel never shows
 * the key, only takes a new one.
 */
export function holdsReplaceableKey(
  db: HeelDb,
  account: { id: string; provider: string },
): boolean {
  if (needsKey(account.provider)) return true;
  if (!isMcpProvider(account.provider)) return false;
  const upstream = upstreamSettings(accountSettings(db, account.id) ?? {});
  if (upstream === null) return false;
  if (upstream.transport === "http" && upstream.oauth) return false;
  if (upstream.transport === "stdio" && upstream.credentialEnv === null) return false;
  return hasCredential(db, account.id);
}
