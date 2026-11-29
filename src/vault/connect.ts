import { and, eq } from "drizzle-orm";
import type { SandboxCredentialDelivery } from "../definitions/credential-delivery.ts";
import type { HeelDb } from "../store/db.ts";
import { newId } from "../store/ids.ts";
import { type AccountStatus, accounts, users } from "../store/schema/org.ts";
import { ConnectError } from "./connect-error.ts";
import type { ConnectInput } from "./connect-input.ts";
import { sandboxCredentialDelivery } from "./delivery-settings.ts";
import { cliAccountSettings, httpAccountSettings, mcpSettings } from "./passthrough-settings.ts";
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

export interface ConnectedAccount {
  accountId: string;
  alias: string;
  provider: string;
  status: AccountStatus;
}

/**
 * Registers an account. Without a credential it stays `reconnect_required`,
 * so every call on it is denied until one is stored. A credential needs an
 * open vault; with no master key, nothing is written.
 */
export function connectAccount(
  db: HeelDb,
  vault: Vault | null,
  input: ConnectInput,
  now: Date,
): ConnectedAccount {
  if (!isValidAlias(input.alias)) {
    throw new ConnectError(
      "invalid_alias",
      "aliases are 1–64 lower-case letters, digits or '-', starting with a letter",
    );
  }
  const passthrough = Object.hasOwn(PASSTHROUGHS, input.provider)
    ? PASSTHROUGHS[input.provider as keyof typeof PASSTHROUGHS]
    : null;
  for (const other of Object.values(PASSTHROUGHS)) {
    if (other !== passthrough && other.hasFlags(input)) {
      throw new ConnectError("invalid_settings", other.flagsError);
    }
  }
  const settings = passthrough?.settings(input) ?? {};
  if (passthrough === null && !isBuiltInProvider(input.provider)) {
    throw new ConnectError(
      "unknown_provider",
      `unknown provider "${input.provider}"; use mcp, or a built-in provider: ${BUILT_IN_PROVIDERS.join(", ")}`,
    );
  }
  const provider = passthrough?.provider(input) ?? input.provider;
  if (SIGNS_IN.has(input.provider) && input.credential !== undefined) {
    throw new ConnectError(
      "invalid_settings",
      `${input.provider} signs in from the Connections page; give no credential`,
    );
  }
  if (input.credential && !vault) {
    throw new ConnectError(
      "vault_unavailable",
      "the vault is not open (no master key), so credentials cannot be stored",
    );
  }
  const accountId = newId("account");
  db.transaction((tx) => {
    const existing = tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.orgId, input.orgId), eq(accounts.alias, input.alias)))
      .get();
    if (existing) {
      throw new ConnectError("alias_taken", `an account named "${input.alias}" already exists`);
    }
    tx.insert(accounts)
      .values({
        id: accountId,
        orgId: input.orgId,
        ownerId: input.ownerId,
        alias: input.alias,
        provider,
        settings,
        // A built-in provider needs its credential first; an MCP server may need none,
        // unless its owner still has to sign in to it (OAuth).
        status:
          passthrough === PASSTHROUGHS.mcp && settings["oauth"] !== true
            ? "active"
            : "reconnect_required",
        createdAt: now,
      })
      .run();
  });
  if (input.credential && vault) {
    try {
      vault.put(accountId, input.credential);
    } catch (error) {
      // Do not leave an alias behind that looks connected but has no credential.
      db.delete(accounts).where(eq(accounts.id, accountId)).run();
      throw error;
    }
  }
  const row = db
    .select({ status: accounts.status })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .get();
  if (!row) throw new Error(`account ${accountId} vanished while connecting`);
  return {
    accountId,
    alias: input.alias,
    provider,
    status: row.status,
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
}

export function listAccounts(db: HeelDb, orgId: string): AccountSummary[] {
  return db
    .select({
      id: accounts.id,
      alias: accounts.alias,
      provider: accounts.provider,
      ownerId: accounts.ownerId,
      owner: users.name,
      status: accounts.status,
      settings: accounts.settings,
    })
    .from(accounts)
    .innerJoin(users, eq(users.id, accounts.ownerId))
    .where(eq(accounts.orgId, orgId))
    .orderBy(accounts.alias)
    .all()
    .map(({ settings, ...row }) => ({
      ...row,
      credentialDelivery: sandboxCredentialDelivery(settings),
    }));
}
