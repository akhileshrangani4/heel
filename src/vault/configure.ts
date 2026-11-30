import { type CliSettings, cliSettings } from "../definitions/cli/settings.ts";
import {
  type CredentialDeliveryChoice,
  envDeliveryRefusedOn,
  type SandboxCredentialDelivery,
} from "../definitions/credential-delivery.ts";
import {
  type StdioUpstream,
  type UpstreamSettings,
  upstreamSettings,
} from "../definitions/mcp/settings.ts";
import { setAccountSettings } from "../store/accounts.ts";
import type { HeelDb } from "../store/db.ts";
import { accountNamed, type ConnectFailure } from "./connect-error.ts";
import type { CredentialPayload } from "./credential.ts";
import {
  checkCredentialEnv,
  deliverySettings,
  sandboxCredentialDelivery,
} from "./delivery-settings.ts";
import type { Vault } from "./vault.ts";

/** What `heel account set` may change. */
export interface ConfigureInput {
  /** The platform heel runs on, for advice that differs there; defaults to this process's. */
  platform?: NodeJS.Platform | undefined;
  /** Empty only with `credentialDelivery: env`. */
  credentialHosts: string[];
  /** Null keeps the account's current auth (`bearer` if it had none). */
  credentialAuth: string | null;
  /** `env` to give the program the credential itself; `proxy` (or null) with hosts. */
  credentialDelivery?: CredentialDeliveryChoice | null | undefined;
  /** A replacement static credential, e.g. after rotating one the program held. */
  credential?: CredentialPayload | undefined;
}

export interface ConfiguredAccount {
  alias: string;
  accountId: string;
  credentialDelivery: SandboxCredentialDelivery | null;
  /**
   * The program held the credential in its environment until now (or did,
   * before heel refused that by default), and it wasn't replaced here:
   * rotate it, since anything the program ran could have copied it.
   */
  rotate: boolean;
}

/** A CLI account's settings; null for an MCP server, whatever its settings hold. */
function cliOf(
  settings: Record<string, unknown>,
  upstream: UpstreamSettings | null,
): CliSettings | null {
  if (upstream !== null) return null;
  return cliSettings(settings);
}

/** The settings of the program that runs in the sandbox: a local MCP server or a CLI. */
function sandboxedOf(
  upstream: UpstreamSettings | null,
  cli: CliSettings | null,
): StdioUpstream | CliSettings | null {
  if (upstream?.transport === "stdio") return upstream;
  return cli;
}

function nextCredentialAuth(
  delivery: CredentialDeliveryChoice | null,
  given: string | null,
  current: string | null,
): string | null {
  if (delivery === "env") return given;
  return given ?? current;
}

/**
 * `heel account set <alias> --credential-host …` (or `--credential-delivery
 * env`): changes how a local MCP server's or a CLI's credential reaches its
 * sandbox, without reconnecting the account. Settings only; the stored
 * credential is untouched unless a replacement is given. The caller stops any
 * running server, so the old environment doesn't outlive the change.
 */
export function configureAccount(
  db: HeelDb,
  vault: Vault | null,
  orgId: string,
  alias: string,
  input: ConfigureInput,
): { ok: true; configured: ConfiguredAccount } | ConnectFailure {
  const named = accountNamed(db, orgId, alias);
  if (!named.ok) return named;
  const row = named.account;
  const upstream = upstreamSettings(row.settings);
  const cli = cliOf(row.settings, upstream);
  const current = sandboxedOf(upstream, cli);
  if (cli?.command === "gh") {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "gh accounts already get their token at heel's egress proxy; there is nothing to set",
    };
  }
  if (current === null || cli?.command === "kubectl") {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "only local MCP servers (heel connect mcp --command) and CLIs (heel connect cli) have credential hosts",
    };
  }
  // An account stored before these checks may name a variable the runner sets; say so now, not at run time.
  if (current.credentialEnv !== null) {
    const env = checkCredentialEnv(current.credentialEnv, cli?.command === "npm");
    if (!env.ok) return env;
  }
  const delivery = input.credentialDelivery ?? null;
  const platform = input.platform ?? process.platform;
  if (input.credentialHosts.length === 0 && delivery !== "env") {
    let message = "give at least one --credential-host <host>, or --credential-delivery env";
    if (envDeliveryRefusedOn(platform)) message = "give at least one --credential-host <host>";
    return { ok: false, code: "invalid_settings", message };
  }
  const checked = deliverySettings(
    {
      egress: current.egress,
      credentialEnv: current.credentialEnv,
      credentialHosts: input.credentialHosts,
      credentialAuth: nextCredentialAuth(delivery, input.credentialAuth, current.credentialAuth),
      credentialDelivery: delivery,
    },
    { npm: cli?.command === "npm", platform },
  );
  if (!checked.ok) return checked;
  const settings = { ...current, ...checked.delivery };
  if (input.credential !== undefined && vault === null) {
    return {
      ok: false,
      code: "vault_unavailable",
      message: "the vault is not open (no master key), so credentials cannot be stored",
    };
  }
  const before = sandboxCredentialDelivery(row.settings);
  const after = sandboxCredentialDelivery(settings);
  // The new credential first: if storing it fails, the account still runs as it did.
  if (input.credential !== undefined) vault?.put(row.id, input.credential);
  setAccountSettings(db, row.id, settings);
  return {
    ok: true,
    configured: {
      alias,
      accountId: row.id,
      credentialDelivery: after,
      // A refused account ran with the credential in its environment before heel refused that.
      rotate:
        after === "proxy" &&
        (before === "env" || before === "refused") &&
        input.credential === undefined,
    },
  };
}
