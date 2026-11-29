import { eq } from "drizzle-orm";
import { cliSettings } from "../definitions/cli/settings.ts";
import type {
  CredentialDeliveryChoice,
  SandboxCredentialDelivery,
} from "../definitions/credential-delivery.ts";
import { upstreamSettings } from "../definitions/mcp/settings.ts";
import type { HeelDb } from "../store/db.ts";
import { accounts } from "../store/schema/org.ts";
import { ConnectError, requireAccount } from "./connect-error.ts";
import type { CredentialPayload } from "./credential.ts";
import {
  checkCredentialEnv,
  deliverySettings,
  sandboxCredentialDelivery,
} from "./delivery-settings.ts";
import type { Vault } from "./vault.ts";

/** What `heel account set` may change. */
export interface ConfigureInput {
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
): ConfiguredAccount {
  const row = requireAccount(db, orgId, alias);
  const upstream = upstreamSettings(row.settings);
  const cli = upstream === null ? cliSettings(row.settings) : null;
  const current = upstream?.transport === "stdio" ? upstream : cli;
  if (current === null || cli?.command === "gh" || cli?.command === "kubectl") {
    throw new ConnectError(
      "invalid_settings",
      cli?.command === "gh"
        ? "gh accounts already get their token at heel's egress proxy; there is nothing to set"
        : "only local MCP servers (heel connect mcp --command) and CLIs (heel connect cli) have credential hosts",
    );
  }
  // An account stored before these checks may name a variable the runner sets; say so now, not at run time.
  if (current.credentialEnv !== null) {
    checkCredentialEnv(current.credentialEnv, cli?.command === "npm");
  }
  const delivery = input.credentialDelivery ?? null;
  if (input.credentialHosts.length === 0 && delivery !== "env") {
    throw new ConnectError(
      "invalid_settings",
      "give at least one --credential-host <host>, or --credential-delivery env",
    );
  }
  const settings = {
    ...current,
    ...deliverySettings(
      {
        egress: current.egress,
        credentialEnv: current.credentialEnv,
        credentialHosts: input.credentialHosts,
        credentialAuth:
          delivery === "env"
            ? input.credentialAuth
            : (input.credentialAuth ?? current.credentialAuth),
        credentialDelivery: delivery,
      },
      { npm: cli?.command === "npm" },
    ),
  };
  if (input.credential !== undefined && vault === null) {
    throw new ConnectError(
      "vault_unavailable",
      "the vault is not open (no master key), so credentials cannot be stored",
    );
  }
  const before = sandboxCredentialDelivery(row.settings);
  const after = sandboxCredentialDelivery(settings);
  // The new credential first: if storing it fails, the account still runs as it did.
  if (input.credential !== undefined) vault?.put(row.id, input.credential);
  db.update(accounts).set({ settings }).where(eq(accounts.id, row.id)).run();
  return {
    alias,
    accountId: row.id,
    credentialDelivery: after,
    // A refused account ran with the credential in its environment before heel refused that.
    rotate:
      after === "proxy" &&
      (before === "env" || before === "refused") &&
      input.credential === undefined,
  };
}
