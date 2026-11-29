import { isNpmConfigEnv } from "../definitions/cli/npm.ts";
import { cliCredentialDelivery, cliSettings } from "../definitions/cli/settings.ts";
import type {
  CredentialDeliveryChoice,
  SandboxCredentialDelivery,
} from "../definitions/credential-delivery.ts";
import { credentialDelivery, isEnvName, upstreamSettings } from "../definitions/mcp/settings.ts";
import { parseCredentialAuth } from "../runner/credential-auth.ts";
import { EgressConfigError, isAllowlisted, parseEgressAllow } from "../runner/egress.ts";
import { isReservedEnv } from "../runner/validate-spec.ts";
import { ConnectError } from "./connect-error.ts";

export function checkEgress(egress: readonly string[]): void {
  try {
    parseEgressAllow(egress);
  } catch (error) {
    if (error instanceof EgressConfigError)
      throw new ConnectError("invalid_settings", error.message);
    throw error;
  }
}

/** A credential variable heel can set: a valid name, and not one the runner or (for npm) heel sets itself. */
export function checkCredentialEnv(name: string, npm: boolean): void {
  if (!isEnvName(name)) {
    throw new ConnectError(
      "invalid_settings",
      "--credential-env must be an environment variable name",
    );
  }
  if (isReservedEnv(name) || (npm && isNpmConfigEnv(name))) {
    throw new ConnectError(
      "invalid_settings",
      `--credential-env ${name} is a variable heel sets itself; name another`,
    );
  }
}

/** How a sandboxed program's credential is to reach it, as `heel connect` and `heel account set` give it. */
interface DeliveryFlags {
  egress: readonly string[];
  credentialEnv: string | null;
  credentialHosts: readonly string[];
  credentialAuth: string | null;
  credentialDelivery: CredentialDeliveryChoice | null;
}

/** What an account stores about its credential's delivery (see `definitions/credential-delivery.ts`). */
interface DeliveryStored {
  credentialHosts: string[];
  credentialAuth: string | null;
  credentialDelivery: CredentialDeliveryChoice | null;
}

/**
 * A sandboxed program's delivery settings, checked:
 *
 * - With credential hosts: each is one the program may reach, a credential
 *   variable carries the placeholder (npm may go without: heel writes its
 *   token into npm's config), and the auth is one heel can rewrite (never a
 *   URL query), `bearer` by default and the only one npm sends.
 * - `--credential-delivery env`: the operator chose to give the program the
 *   credential itself; there must be a variable for it, and no hosts.
 * - Neither, with a credential variable: refused, naming both fixes, since
 *   such an account's calls would be refused anyway.
 */
export function deliverySettings(flags: DeliveryFlags, options: { npm: boolean }): DeliveryStored {
  const hosts = flags.credentialHosts;
  if (flags.credentialDelivery === "env") {
    if (hosts.length > 0 || flags.credentialAuth !== null) {
      throw new ConnectError(
        "invalid_settings",
        "--credential-delivery env gives the program the credential itself; leave out --credential-host and --credential-auth",
      );
    }
    if (flags.credentialEnv === null) {
      throw new ConnectError(
        "invalid_settings",
        "--credential-delivery env needs a variable for the credential (--credential-env <NAME> on heel connect), and this account has none",
      );
    }
    return { credentialHosts: [], credentialAuth: null, credentialDelivery: "env" };
  }
  if (hosts.length === 0) {
    if (flags.credentialDelivery === "proxy") {
      throw new ConnectError(
        "invalid_settings",
        "--credential-delivery proxy needs --credential-host <host>, the hosts heel adds the credential for",
      );
    }
    if (flags.credentialAuth !== null) {
      throw new ConnectError(
        "invalid_settings",
        "--credential-auth needs --credential-host <host>",
      );
    }
    if (flags.credentialEnv !== null) {
      throw new ConnectError(
        "invalid_settings",
        `the credential would be in the program's environment (${flags.credentialEnv}), where anything it runs can read it. ` +
          "Add --credential-host <host> (one of its --egress hosts) and heel adds the credential on the wire instead, " +
          "or accept that risk with --credential-delivery env",
      );
    }
    return { credentialHosts: [], credentialAuth: null, credentialDelivery: null };
  }
  if (flags.credentialEnv === null && !options.npm) {
    throw new ConnectError(
      "invalid_settings",
      "--credential-host needs --credential-env <NAME>, the variable the program reads its credential from",
    );
  }
  let egress: ReturnType<typeof parseEgressAllow>;
  let parsed: ReturnType<typeof parseEgressAllow>;
  try {
    egress = parseEgressAllow(flags.egress);
    parsed = parseEgressAllow(hosts);
  } catch (error) {
    if (error instanceof EgressConfigError)
      throw new ConnectError("invalid_settings", error.message);
    throw error;
  }
  const outside = parsed.findIndex((host) => !isAllowlisted(egress, host));
  if (outside !== -1) {
    throw new ConnectError(
      "invalid_settings",
      `--credential-host ${hosts[outside]} isn't one of the account's --egress hosts`,
    );
  }
  const auth = flags.credentialAuth ?? "bearer";
  if (parseCredentialAuth(auth) === null) {
    throw new ConnectError(
      "invalid_settings",
      "--credential-auth is bearer, basic or header:<Name>; heel won't put a credential in a URL",
    );
  }
  if (options.npm && auth !== "bearer") {
    throw new ConnectError(
      "invalid_settings",
      "npm sends its registry token as a bearer token: --credential-auth bearer (or leave it out)",
    );
  }
  return { credentialHosts: [...hosts], credentialAuth: auth, credentialDelivery: "proxy" };
}

/**
 * How an account's credential reaches its sandbox: `proxy` (heel adds it on
 * the wire), `env` (the sandboxed program holds it, as the operator chose),
 * `refused` (it would hold it, unchosen, so calls are refused), or null when
 * no sandbox gets it (built-in providers, HTTP accounts, remote MCP servers).
 */
export function sandboxCredentialDelivery(
  settings: Record<string, unknown>,
): SandboxCredentialDelivery | null {
  const upstream = upstreamSettings(settings);
  if (upstream?.transport === "stdio") return credentialDelivery(upstream);
  if (upstream !== null) return null;
  const cli = cliSettings(settings);
  if (cli === null) return null;
  return cliCredentialDelivery(cli);
}
