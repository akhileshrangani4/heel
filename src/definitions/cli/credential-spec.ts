import {
  type CredentialAuth,
  newPlaceholder,
  parseCredentialAuth,
} from "../../runner/credential-auth.ts";
import { parseHostPort } from "../../runner/egress.ts";
import type { CredentialInjection, SandboxSpec } from "../../runner/spec.ts";
import { CredentialDeliveryRefused } from "../credential-delivery.ts";
import { NPM_ENV, NPMRC_FILE, npmUserConfig } from "./npm.ts";
import { type CliSettings, cliCredentialDelivery, GH_EGRESS, GH_UPLOAD_HOSTS } from "./settings.ts";

/** The base64 forms of a secret, so a command that encodes it is still scrubbed. */
function encodings(secret: string): string[] {
  const bytes = Buffer.from(secret, "utf8");
  return [bytes.toString("base64"), bytes.toString("base64url"), bytes.toString("hex")];
}

/** `gh` sends `Authorization: token <GH_TOKEN>`; GitHub also takes `bearer`. */
const GH_AUTH: CredentialAuth = { type: "authorization", schemes: ["token", "bearer"] };

const GH_CREDENTIAL_HOSTS: ReadonlySet<string> = new Set([...GH_EGRESS, ...GH_UPLOAD_HOSTS]);

/**
 * The account's egress entries heel's proxy adds gh's token on: those naming
 * one of a fixed list of GitHub's hosts on port 443, and nothing else, so an
 * operator who allows another host never sends it the token.
 */
export function ghCredentialHosts(egress: readonly string[]): string[] {
  const seen = new Set<string>();
  const hosts: string[] = [];
  for (const entry of egress) {
    const target = parseHostPort(entry, 443);
    if (target === undefined || target.port !== 443) continue;
    if (!GH_CREDENTIAL_HOSTS.has(target.host) || seen.has(target.host)) continue;
    seen.add(target.host);
    hosts.push(entry);
  }
  return hosts;
}

/**
 * How the credential reaches each CLI. `credential` is its value now, for the
 * host-side output scrub; `current` reads it again for each request heel's
 * proxy injects it into. Throws `CredentialDeliveryRefused` for an account
 * whose delivery is refused; `normalize` refuses those calls first.
 */
export function credentialSpec(
  settings: CliSettings,
  credential: string,
  current: () => Promise<string>,
  repo: string | undefined,
  alias: string,
): Pick<SandboxSpec, "env" | "secretEnv" | "files" | "secrets"> & {
  inject?: CredentialInjection;
} {
  if (settings.command === "gh") {
    // Only GitHub's own hosts get the token; any other --egress host gets the placeholder at most.
    const hosts = ghCredentialHosts(settings.egress);
    const placeholder = newPlaceholder();
    return {
      ...(hosts.length === 0
        ? {}
        : { inject: { hosts, auth: GH_AUTH, placeholder, credential: current } }),
      env: {
        // Inert: heel's proxy swaps it for the token, in the Authorization header only.
        GH_TOKEN: placeholder,
        // Never wait on a terminal, and no update check over the network.
        GH_PROMPT_DISABLED: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
        // git never reads the agent's checkout: its config and hooks could run code with GH_TOKEN set.
        GIT_DIR: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        // The repo rules saw, not one gh would read from git remotes.
        ...(repo === undefined ? {} : { GH_REPO: repo }),
      },
      // The sandbox never had it, but an upstream could still echo it back.
      secrets: [credential, ...encodings(credential)],
    };
  }
  const credentialEnv = settings.credentialEnv;
  const delivery = cliCredentialDelivery(settings);
  if (delivery === "proxy") {
    const auth = parseCredentialAuth(settings.credentialAuth ?? "bearer");
    if (auth === null) throw new Error(`bad credentialAuth ${settings.credentialAuth}`);
    const placeholder = newPlaceholder();
    const npm = settings.command === "npm";
    return {
      inject: { hosts: settings.credentialHosts, auth, placeholder, credential: current },
      env: {
        ...(credentialEnv === null ? {} : { [credentialEnv]: placeholder }),
        // After the operator's variable, so heel's own settings always win.
        ...(npm ? NPM_ENV : {}),
      },
      ...(npm
        ? {
            files: [
              { name: NPMRC_FILE, content: npmUserConfig(settings.credentialHosts, placeholder) },
            ],
          }
        : {}),
      // The sandbox never had it, but an upstream could still echo it back.
      secrets: [credential, ...encodings(credential)],
    };
  }
  if (delivery !== "env" || credentialEnv === null) {
    throw new CredentialDeliveryRefused(alias, "cli");
  }
  return { secretEnv: { [credentialEnv]: credential }, secrets: encodings(credential) };
}
