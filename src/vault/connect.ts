import { cliSettings } from "../definitions/cli/settings.ts";
import type { SandboxCredentialDelivery } from "../definitions/credential-delivery.ts";
import { unhideableOperations } from "../definitions/http/unhideable.ts";
import {
  type AccountStatus,
  accountState,
  accountsInOrg,
  addAccount,
  unregisterAccount,
} from "../store/accounts.ts";
import { closeConnectedRequests } from "../store/agent-requests-connected.ts";
import type { HeelDb } from "../store/db.ts";
import { newId } from "../store/ids.ts";
import { cliAccountSettings } from "./cli-account-settings.ts";
import type { ConnectFailure } from "./connect-error.ts";
import type { ConnectInput } from "./connect-input.ts";
import { sandboxCredentialDelivery } from "./delivery-settings.ts";
import { type CheckedSettings, httpAccountSettings, mcpSettings } from "./passthrough-settings.ts";
import {
  BUILT_IN_PROVIDERS,
  cliProvider,
  isBuiltInProvider,
  mcpProvider,
  SIGNS_IN,
} from "./providers.ts";
import type { Vault } from "./vault.ts";

/**
 * The skeleton behind `heel connect`: it registers an account alias and,
 * when given one, stores a static credential in the vault.
 *
 * An MCP passthrough account (`heel connect mcp --as notes --url …`) points
 * at someone else's MCP server. Its provider is `mcp:<alias>`, its URL lives in `settings`, and its credential is optional: an
 * upstream that needs no token is usable as soon as it's connected.
 */

/**
 * Aliases name the account in rules and become a Python module in code mode
 * (`gmail-work` → `gmail_work`), so they start with a letter and use only
 * lower-case letters, digits and hyphens; that also keeps the `-`→`_`
 * mapping one-to-one.
 */
const ALIAS = /^[a-z][a-z0-9-]{0,63}$/;

export function isValidAlias(alias: string): boolean {
  return ALIAS.test(alias);
}

/**
 * The accounts heel passes calls through to, by what `heel connect` calls
 * them: someone else's MCP server, an HTTP API, or a CLI. Each is stored under
 * the provider `<kind>:<name>`, and each has flags no other kind may be given.
 */
const PASSTHROUGHS = {
  mcp: {
    hasFlags: (input: ConnectInput) => input.url !== undefined || input.stdio !== undefined,
    flagsError: "--url and --command are only for mcp accounts",
    settings: mcpSettings,
    provider: (input: ConnectInput) => mcpProvider(input.alias),
  },
  http: {
    hasFlags: (input: ConnectInput) => input.http !== undefined,
    flagsError: "--base-url and --openapi are only for http accounts",
    settings: httpAccountSettings,
    provider: (input: ConnectInput) => `http:${input.alias}`,
  },
  cli: {
    hasFlags: (input: ConnectInput) => input.cli !== undefined,
    flagsError: "--bin is only for cli accounts",
    settings: cliAccountSettings,
    // `settings` has already refused an input with no `cli`.
    provider: (input: ConnectInput) => cliProvider((input.cli as { command: string }).command),
  },
};

type Passthrough = (typeof PASSTHROUGHS)[keyof typeof PASSTHROUGHS];

function passthroughFor(provider: string): Passthrough | null {
  if (!Object.hasOwn(PASSTHROUGHS, provider)) return null;
  return PASSTHROUGHS[provider as keyof typeof PASSTHROUGHS];
}

/** A built-in provider stores no settings. */
function settingsFor(passthrough: Passthrough | null, input: ConnectInput): CheckedSettings {
  if (passthrough === null) return { ok: true, settings: {} };
  return passthrough.settings(input);
}

/**
 * An MCP server without OAuth is ready as it is. One its owner signs in to
 * waits for that sign-in, and any other account waits for its key.
 */
function firstStatus(
  passthrough: Passthrough | null,
  provider: string,
  settings: Record<string, unknown>,
): AccountStatus {
  if (passthrough === PASSTHROUGHS.mcp && settings["oauth"] !== true) return "active";
  if (passthrough === PASSTHROUGHS.mcp || SIGNS_IN.has(provider)) return "sign_in_needed";
  return "reconnect_required";
}

/**
 * How an agent's request would name this account: a built-in service, or a
 * remote MCP server by its URL. Null for what an agent can't ask for.
 */
function requestedAs(
  passthrough: Passthrough | null,
  provider: string,
  settings: Record<string, unknown>,
): { provider: string; url: string | null } | null {
  if (passthrough === null) return { provider, url: null };
  const url = settings["url"];
  if (passthrough === PASSTHROUGHS.mcp && typeof url === "string") {
    return { provider: "mcp", url: new URL(url).href };
  }
  return null;
}

export interface ConnectedAccount {
  accountId: string;
  alias: string;
  provider: string;
  status: AccountStatus;
}

/**
 * Registers an account. One that needs a credential starts
 * `sign_in_needed` or `reconnect_required`, so every call on it is denied
 * until one is stored. A credential needs an open vault; with no master
 * key, nothing is written. A refusal writes nothing either.
 */
export function connectAccount(
  db: HeelDb,
  vault: Vault | null,
  input: ConnectInput,
  now: Date,
): { ok: true; account: ConnectedAccount } | ConnectFailure {
  if (!isValidAlias(input.alias)) {
    return {
      ok: false,
      code: "invalid_alias",
      message: "aliases are 1–64 lower-case letters, digits or '-', starting with a letter",
    };
  }
  const passthrough = passthroughFor(input.provider);
  if (input.oauthClient !== undefined && passthrough !== PASSTHROUGHS.mcp) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--client-id is only for remote mcp servers",
    };
  }
  for (const other of Object.values(PASSTHROUGHS)) {
    if (other !== passthrough && other.hasFlags(input)) {
      return { ok: false, code: "invalid_settings", message: other.flagsError };
    }
  }
  const checked = settingsFor(passthrough, input);
  if (!checked.ok) return checked;
  const { settings } = checked;
  if (passthrough === null && !isBuiltInProvider(input.provider)) {
    return {
      ok: false,
      code: "unknown_provider",
      message: `unknown provider "${input.provider}"; use mcp, or a built-in provider: ${BUILT_IN_PROVIDERS.join(", ")}`,
    };
  }
  const provider = passthrough?.provider(input) ?? input.provider;
  if (SIGNS_IN.has(input.provider) && input.credential !== undefined) {
    return {
      ok: false,
      code: "invalid_settings",
      message: `${input.provider} signs in from the Connections page; give no credential`,
    };
  }
  if ((input.credential || input.oauthClient?.clientSecret !== undefined) && !vault) {
    return {
      ok: false,
      code: "vault_unavailable",
      message: "the vault is not open (no master key), so credentials cannot be stored",
    };
  }
  const accountId = newId("account");
  const added = addAccount(db, {
    id: accountId,
    orgId: input.orgId,
    ownerId: input.ownerId,
    alias: input.alias,
    provider,
    settings,
    status: firstStatus(passthrough, input.provider, settings),
    createdAt: now,
  });
  if (!added) {
    return {
      ok: false,
      code: "alias_taken",
      message: `an account named "${input.alias}" already exists`,
    };
  }
  const clientSecret = input.oauthClient?.clientSecret;
  if ((input.credential || clientSecret !== undefined) && vault) {
    try {
      if (clientSecret !== undefined) vault.putClientSecret(accountId, clientSecret);
      if (input.credential) vault.put(accountId, input.credential);
    } catch (error) {
      // Do not leave an alias behind that looks connected but has no credential.
      unregisterAccount(db, accountId);
      throw error;
    }
  }
  const row = accountState(db, accountId);
  if (!row) throw new Error(`account ${accountId} vanished while connecting`);
  // An account an agent asked for under this name is now connected: its request closes.
  const asked = requestedAs(passthrough, provider, settings);
  if (asked !== null) {
    closeConnectedRequests(
      db,
      { orgId: input.orgId, ownerId: input.ownerId, alias: input.alias, accountId, ...asked },
      now,
    );
  }
  return {
    ok: true,
    account: { accountId, alias: input.alias, provider, status: row.status },
  };
}

export interface AccountSummary {
  id: string;
  alias: string;
  provider: string;
  ownerId: string;
  /** The owner's user name, as rules files are named. */
  owner: string;
  status: AccountStatus;
  /**
   * For accounts whose credential a sandboxed program uses: `env` means the
   * program holds it (the operator chose that), `refused` that its calls are
   * refused until the operator chooses.
   */
  credentialDelivery: SandboxCredentialDelivery | null;
  /** Operations whose responses heel can't hide in (HTTP accounts only), as `<METHOD> <path>`. */
  unhideable: string[];
  /** A CLI account's command and the binary heel runs for it; null for any other account. */
  cli: { command: string; bin: string } | null;
}

export function listAccounts(db: HeelDb, orgId: string): AccountSummary[] {
  return accountsInOrg(db, orgId).map(({ settings, ...row }) => ({
    ...row,
    credentialDelivery: sandboxCredentialDelivery(settings),
    unhideable: unhideableOperations(settings),
    cli: cliBinaryOf(settings),
  }));
}

function cliBinaryOf(settings: Record<string, unknown>): { command: string; bin: string } | null {
  const cli = cliSettings(settings);
  if (cli === null) return null;
  return { command: cli.command, bin: cli.bin };
}
