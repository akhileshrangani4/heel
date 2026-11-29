import { realpathSync } from "node:fs";
import { isLoopbackUrl } from "../config/schema.ts";
import { GH_EGRESS } from "../definitions/cli/settings.ts";
import { OpenApiError, type Operation, parseOpenApi } from "../definitions/http/openapi.ts";
import { EgressConfigError, parseEgressAllow } from "../runner/egress.ts";
import { ConnectError } from "./connect-error.ts";
import type { ConnectInput } from "./connect-input.ts";
import { checkCredentialEnv, checkEgress, deliverySettings } from "./delivery-settings.ts";

/** Pure: `bearer`, `basic`, `header:<name>` or `query:<name>`, as settings store it. */
export function parseHttpAuth(text: string) {
  if (text === "bearer" || text === "basic") return { type: text } as const;
  const match = /^(header|query):([A-Za-z0-9_.-]{1,64})$/.exec(text);
  if (match === null) return null;
  const name = match[2] as string;
  // Headers that frame the request itself can't carry a credential.
  if (match[1] === "header" && RESERVED_AUTH_HEADERS.has(name.toLowerCase())) return null;
  return { type: match[1] as "header" | "query", name } as const;
}

const RESERVED_AUTH_HEADERS = new Set([
  "host",
  "content-type",
  "content-length",
  "transfer-encoding",
  "connection",
  "accept",
  "te",
  "upgrade",
  "trailer",
]);

/** The settings an HTTP account stores: its base URL, how it authenticates, and its operations. */
export function httpAccountSettings(input: ConnectInput): Record<string, unknown> {
  const http = input.http;
  if (http === undefined) {
    throw new ConnectError("invalid_settings", "http needs --base-url, --auth and --openapi");
  }
  const problem = upstreamUrlProblem(http.baseUrl);
  if (problem !== null)
    throw new ConnectError("invalid_settings", problem.replace("upstream", "base"));
  const auth = parseHttpAuth(http.auth);
  if (auth === null) {
    throw new ConnectError(
      "invalid_settings",
      "--auth is bearer, basic, header:<name> or query:<name>",
    );
  }
  let operations: Operation[];
  try {
    operations = parseOpenApi(http.openapi);
  } catch (error) {
    if (error instanceof OpenApiError) throw new ConnectError("invalid_settings", error.message);
    throw error;
  }
  if (input.credential === undefined) {
    throw new ConnectError(
      "invalid_settings",
      "an http account needs its credential (--credential-stdin)",
    );
  }
  return { transport: "http", baseUrl: http.baseUrl, auth, operations };
}

/** The settings a CLI account stores; see `definitions/cli/settings.ts`. */
export function cliAccountSettings(input: ConnectInput): Record<string, unknown> {
  const cli = input.cli;
  if (cli === undefined)
    throw new ConnectError("invalid_settings", "cli needs <command> and --bin <path>");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(cli.command)) {
    throw new ConnectError(
      "invalid_settings",
      "the command name is letters, digits, '.', '_' or '-'",
    );
  }
  if (!cli.bin.startsWith("/")) {
    throw new ConnectError(
      "invalid_settings",
      "--bin must be an absolute path; heel never looks it up on PATH",
    );
  }
  // The path stored is the binary itself, not a link someone could repoint later (I-34).
  let real: string | null = null;
  try {
    real = realpathSync(cli.bin);
  } catch {
    real = null;
  }
  if (real === null) {
    throw new ConnectError("invalid_settings", `--bin ${cli.bin} doesn't exist on this host`);
  }
  if (real !== cli.bin) {
    throw new ConnectError(
      "invalid_settings",
      `--bin must be the binary itself, not a link: use ${real}`,
    );
  }
  if (cli.command === "kubectl") {
    // kubectl reads its credential from a kubeconfig file in the sandbox, and a
    // command can be pointed at that file (a symlink the agent leaves in its
    // work root, read with --from-file) and print or upload it. Until heel can
    // hand kubectl its credential without a readable file, it isn't offered.
    throw new ConnectError(
      "invalid_settings",
      "kubectl isn't supported by heel run yet: its credential would be readable by the command",
    );
  }
  if (input.credential?.type !== "static") {
    throw new ConnectError(
      "invalid_settings",
      "a cli account needs its credential (--credential-stdin)",
    );
  }
  if (cli.command === "gh") {
    if (
      (cli.credentialHosts ?? []).length > 0 ||
      (cli.credentialAuth ?? null) !== null ||
      (cli.credentialDelivery ?? null) !== null
    ) {
      throw new ConnectError(
        "invalid_settings",
        "gh's token always goes through heel's egress proxy; leave out --credential-host, --credential-auth and --credential-delivery",
      );
    }
    const egress = [...GH_EGRESS, ...cli.egress];
    checkEgress(egress);
    return { transport: "cli", command: "gh", bin: cli.bin, egress, credentialEnv: null };
  }
  const npm = cli.command === "npm";
  if (cli.credentialEnv === null && !(npm && (cli.credentialHosts ?? []).length > 0)) {
    if (npm) {
      throw new ConnectError(
        "invalid_settings",
        "npm needs --credential-host <registry host>: heel writes npm's token for it as a placeholder",
      );
    }
    throw new ConnectError(
      "invalid_settings",
      "a CLI heel doesn't know needs --credential-env <NAME>",
    );
  }
  if (cli.credentialEnv !== null) checkCredentialEnv(cli.credentialEnv, npm);
  const egress = [...cli.egress];
  if (egress.length > 0) checkEgress(egress);
  return {
    transport: "cli",
    command: cli.command,
    bin: cli.bin,
    egress,
    credentialEnv: cli.credentialEnv,
    ...deliverySettings(
      {
        egress,
        credentialEnv: cli.credentialEnv,
        credentialHosts: cli.credentialHosts ?? [],
        credentialAuth: cli.credentialAuth ?? null,
        credentialDelivery: cli.credentialDelivery ?? null,
      },
      { npm },
    ),
  };
}

/**
 * The settings an MCP passthrough account stores: a remote server's URL, or
 * how to start a local one. Exactly one of the two.
 */
export function mcpSettings(input: ConnectInput): Record<string, unknown> {
  if ((input.url === undefined) === (input.stdio === undefined)) {
    throw new ConnectError(
      "invalid_settings",
      "mcp needs either --url <upstream> or --command <path>",
    );
  }
  if (input.url !== undefined) {
    const problem = upstreamUrlProblem(input.url);
    if (problem !== null) throw new ConnectError("invalid_settings", problem);
    if (input.oauth === true && input.credential !== undefined) {
      throw new ConnectError(
        "invalid_settings",
        "--oauth signs in from the Connections page; give no token",
      );
    }
    return {
      transport: "http",
      url: input.url,
      oauth: input.oauth === true,
      ...(input.publicOnly === true && { publicOnly: true }),
    };
  }
  if (input.oauth === true) {
    throw new ConnectError("invalid_settings", "--oauth is for remote servers (--url)");
  }
  const stdio = input.stdio as NonNullable<ConnectInput["stdio"]>;
  if (!stdio.command.startsWith("/")) {
    throw new ConnectError(
      "invalid_settings",
      "--command must be an absolute path; heel never looks it up on PATH",
    );
  }
  try {
    parseEgressAllow(stdio.egress);
  } catch (error) {
    if (error instanceof EgressConfigError)
      throw new ConnectError("invalid_settings", error.message);
    throw error;
  }
  if (!stdio.mounts.every((path) => path.startsWith("/"))) {
    throw new ConnectError("invalid_settings", "--mount paths must be absolute");
  }
  if (stdio.credentialEnv !== null) checkCredentialEnv(stdio.credentialEnv, false);
  if (input.credential !== undefined && stdio.credentialEnv === null) {
    throw new ConnectError(
      "invalid_settings",
      "a local server's credential needs --credential-env <NAME>",
    );
  }
  return {
    transport: "stdio",
    command: stdio.command,
    args: stdio.args,
    egress: stdio.egress,
    credentialEnv: stdio.credentialEnv,
    ...deliverySettings(
      {
        egress: stdio.egress,
        credentialEnv: stdio.credentialEnv,
        credentialHosts: stdio.credentialHosts ?? [],
        credentialAuth: stdio.credentialAuth ?? null,
        credentialDelivery: stdio.credentialDelivery ?? null,
      },
      { npm: false },
    ),
    mounts: stdio.mounts,
  };
}

/** Pure: why an upstream MCP URL can't be used, or null. https, or http on loopback only. */
export function upstreamUrlProblem(text: string): string | null {
  if (!URL.canParse(text)) return "the upstream URL doesn't parse";
  const url = new URL(text);
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && isLoopbackUrl(url)) return null;
  return "the upstream URL must be https:// (http:// only on localhost)";
}
