import { isNpmConfigEnv } from "../definitions/cli/npm.ts";
import { cliCredentialDelivery, cliSettings } from "../definitions/cli/settings.ts";
import type {
  CredentialDeliveryChoice,
  SandboxCredentialDelivery,
} from "../definitions/credential-delivery.ts";
import { credentialDelivery, isEnvName, upstreamSettings } from "../definitions/mcp/settings.ts";
import { runsOutsideSandbox } from "../definitions/sandbox-choice.ts";
import { parseCredentialAuth } from "../runner/credential-auth.ts";
import { type EgressTarget, isAllowlisted, parseEgressAllow } from "../runner/egress.ts";
import { isReservedEnv } from "../runner/validate-spec.ts";
import type { Failure } from "../util/result.ts";

export type SettingsFailure = Failure<"invalid_settings">;

/** `parseEgressAllow`, with a bad entry failing as a setting the account can't have. */
export function egressAllow(
  entries: readonly string[],
): { ok: true; allow: EgressTarget[] } | SettingsFailure {
  const parsed = parseEgressAllow(entries);
  if (!parsed.ok) return { ok: false, code: "invalid_settings", message: parsed.message };
  return { ok: true, allow: parsed.targets };
}

/** A credential variable heel can set: a valid name, and not one the runner or (for npm) heel sets itself. */
export function checkCredentialEnv(name: string, npm: boolean): { ok: true } | SettingsFailure {
  if (!isEnvName(name)) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--credential-env must be an environment variable name",
    };
  }
  if (isReservedEnv(name) || (npm && isNpmConfigEnv(name))) {
    return {
      ok: false,
      code: "invalid_settings",
      message: `--credential-env ${name} is a variable heel sets itself; name another`,
    };
  }
  return { ok: true };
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
export function deliverySettings(
  flags: DeliveryFlags,
  options: { npm: boolean },
): { ok: true; delivery: DeliveryStored } | SettingsFailure {
  const hosts = flags.credentialHosts;
  if (flags.credentialDelivery === "env") {
    if (hosts.length > 0 || flags.credentialAuth !== null) {
      return {
        ok: false,
        code: "invalid_settings",
        message:
          "--credential-delivery env gives the program the credential itself; leave out --credential-host and --credential-auth",
      };
    }
    if (flags.credentialEnv === null) {
      return {
        ok: false,
        code: "invalid_settings",
        message:
          "--credential-delivery env needs a variable for the credential (--credential-env <NAME> on heel connect), and this account has none",
      };
    }
    return {
      ok: true,
      delivery: { credentialHosts: [], credentialAuth: null, credentialDelivery: "env" },
    };
  }
  if (hosts.length === 0) return deliveryWithoutHosts(flags);
  if (flags.credentialEnv === null && !options.npm) {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "--credential-host needs --credential-env <NAME>, the variable the program reads its credential from",
    };
  }
  const egress = egressAllow(flags.egress);
  if (!egress.ok) return egress;
  const parsed = egressAllow(hosts);
  if (!parsed.ok) return parsed;
  const outside = parsed.allow.findIndex((host) => !isAllowlisted(egress.allow, host));
  if (outside !== -1) {
    return {
      ok: false,
      code: "invalid_settings",
      message: `--credential-host ${hosts[outside]} isn't one of the account's --egress hosts`,
    };
  }
  const auth = flags.credentialAuth ?? "bearer";
  if (parseCredentialAuth(auth) === null) {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "--credential-auth is bearer, basic or header:<Name>; heel won't put a credential in a URL",
    };
  }
  if (options.npm && auth !== "bearer") {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "npm sends its registry token as a bearer token: --credential-auth bearer (or leave it out)",
    };
  }
  return {
    ok: true,
    delivery: { credentialHosts: [...hosts], credentialAuth: auth, credentialDelivery: "proxy" },
  };
}

/** No credential hosts: nothing to deliver, unless a credential variable would hold it unchosen. */
function deliveryWithoutHosts(
  flags: DeliveryFlags,
): { ok: true; delivery: DeliveryStored } | SettingsFailure {
  if (flags.credentialDelivery === "proxy") {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        "--credential-delivery proxy needs --credential-host <host>, the hosts heel adds the credential for",
    };
  }
  if (flags.credentialAuth !== null) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--credential-auth needs --credential-host <host>",
    };
  }
  if (flags.credentialEnv !== null) {
    return {
      ok: false,
      code: "invalid_settings",
      message:
        `the credential would be in the program's environment (${flags.credentialEnv}), where anything it runs can read it. ` +
        "Add --credential-host <host> (one of its --egress hosts) and heel adds the credential on the wire instead, " +
        "or accept that risk with --credential-delivery env",
    };
  }
  return {
    ok: true,
    delivery: { credentialHosts: [], credentialAuth: null, credentialDelivery: null },
  };
}

/**
 * How an account's credential reaches its sandbox: `proxy` (heel adds it on
 * the wire), `env` (the sandboxed program holds it, as the operator chose),
 * `refused` (it would hold it, unchosen, so calls are refused), or null when
 * no sandbox gets it (built-in providers, HTTP accounts, remote MCP servers).
 * Outside the sandbox (`--no-sandbox`) nothing adds it on the wire, so the
 * program holds it: `env` (ADR 0011).
 */
export function sandboxCredentialDelivery(
  settings: Record<string, unknown>,
): SandboxCredentialDelivery | null {
  const delivery = storedDelivery(settings);
  if (delivery === "proxy" && runsOutsideSandbox(settings)) return "env";
  return delivery;
}

function storedDelivery(settings: Record<string, unknown>): SandboxCredentialDelivery | null {
  const upstream = upstreamSettings(settings);
  if (upstream?.transport === "stdio") return credentialDelivery(upstream);
  if (upstream !== null) return null;
  const cli = cliSettings(settings);
  if (cli === null) return null;
  return cliCredentialDelivery(cli);
}
/** Stored only when the owner chose it (`--no-sandbox`); absent means sandboxed. */
export function outsideSandbox(noSandbox: boolean | undefined): { noSandbox?: true } {
  if (noSandbox === true) return { noSandbox: true };
  return {};
}
