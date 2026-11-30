import { cliSettings } from "../definitions/cli/settings.ts";
import { setAccountSettings } from "../store/accounts.ts";
import type { HeelDb } from "../store/db.ts";
import { checkCliBin } from "./cli-account-settings.ts";
import { accountNamed, type ConnectFailure } from "./connect-error.ts";

/**
 * `heel account set <alias> --bin <path>`: points a CLI account at another
 * binary, after an upgrade removed the old one, keeping its credential,
 * sharing and approvers. The path is checked as `heel connect cli` checks
 * it: absolute, there, and the file itself, never a link (I-34).
 */
export function setCliBinary(
  db: HeelDb,
  orgId: string,
  alias: string,
  bin: string,
): { ok: true; account: { alias: string; accountId: string; bin: string } } | ConnectFailure {
  const named = accountNamed(db, orgId, alias);
  if (!named.ok) return named;
  const row = named.account;
  if (cliSettings(row.settings) === null) {
    return {
      ok: false,
      code: "invalid_settings",
      message: `"${alias}" isn't a CLI account (heel connect cli), so it has no --bin`,
    };
  }
  const checked = checkCliBin(bin);
  if (!checked.ok) return checked;
  setAccountSettings(db, row.id, { ...row.settings, bin });
  return { ok: true, account: { alias, accountId: row.id, bin } };
}
