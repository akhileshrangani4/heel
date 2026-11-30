/**
 * A sandboxed program's whole environment, the same on both backends but for
 * where its HOME, TMPDIR, CA bundle and proxy are, and the values scrubbed
 * from its output.
 */
import { parseHostPort } from "./egress.ts";
import { RELAY_PORT, SANDBOX_CA_PATH, SANDBOX_HOME, SANDBOX_TMP, TRUST_ENV } from "./layout.ts";
import type { SandboxSpec } from "./spec.ts";

/** The sandbox's own loopback names, reached directly rather than through the proxy. */
const LOOPBACK_NAMES = ["localhost", "127.0.0.1", "::1"];

/**
 * `NO_PROXY` for a sandbox: its own loopback, so Node's env proxy doesn't
 * send a server talking to itself out to heel. A loopback name the egress
 * list allows (a service on the host's loopback) is left out: that one must
 * go through the proxy, the only route to the host.
 */
export function sandboxNoProxy(allow: readonly string[]): string {
  const allowed = new Set(allow.map((entry) => parseHostPort(entry, 443)?.host));
  return LOOPBACK_NAMES.filter((name) => !allowed.has(name)).join(",");
}
const SANDBOX_PATH_ENV = "/usr/local/bin:/usr/bin:/bin";

/** Where the program finds its HOME, TMPDIR, CA bundle and proxy; bwrap's fixed layout by default. */
export interface EnvLayout {
  /** Where programs are looked up; the bwrap sandbox's own by default. */
  readonly path?: string;
  readonly home: string;
  readonly tmp: string;
  readonly caPath: string;
  readonly proxy: string;
}

const BWRAP_LAYOUT: EnvLayout = {
  home: SANDBOX_HOME,
  tmp: SANDBOX_TMP,
  caPath: SANDBOX_CA_PATH,
  proxy: `http://127.0.0.1:${RELAY_PORT}`,
};

/** The program's whole environment; nothing is inherited from heel. */
export function sandboxEnv(
  spec: SandboxSpec,
  egress: boolean,
  trust = false,
  layout: EnvLayout = BWRAP_LAYOUT,
): Record<string, string> {
  const env: Record<string, string> = {
    ...spec.env,
    ...spec.secretEnv,
    HOME: layout.home,
    TMPDIR: layout.tmp,
    PATH: layout.path ?? SANDBOX_PATH_ENV,
  };
  if (egress) {
    const proxy = layout.proxy;
    const noProxy = sandboxNoProxy(egressAllow(spec.network));
    Object.assign(env, {
      HTTPS_PROXY: proxy,
      HTTP_PROXY: proxy,
      https_proxy: proxy,
      http_proxy: proxy,
      // Node's fetch and http ignore the proxy variables without it, and there is no other route.
      NODE_USE_ENV_PROXY: "1",
      // Loopback names other than an allowlisted one never go to the proxy, which would refuse them.
      NO_PROXY: noProxy,
      no_proxy: noProxy,
    });
  }
  if (trust) for (const name of TRUST_ENV) env[name] = layout.caPath;
  return env;
}

/** Every value scrubbed from the output: credential env values and the explicit list. */
export function secretsOf(spec: SandboxSpec): string[] {
  const values = [...Object.values(spec.secretEnv ?? {}), ...(spec.secrets ?? [])];
  return [...new Set(values.filter((value) => value !== ""))];
}

function egressAllow(network: SandboxSpec["network"]): readonly string[] {
  if (network?.kind === "egress") return network.allow;
  return [];
}
