import { isLoopbackUrl } from "../config/schema.ts";
import { parseOpenApi } from "../definitions/http/openapi.ts";
import type { ConnectInput } from "./connect-input.ts";
import {
  checkCredentialEnv,
  deliverySettings,
  egressAllow,
  type SettingsFailure,
} from "./delivery-settings.ts";

/** The settings a passthrough account stores, checked; see `connect.ts`. */
export type CheckedSettings = { ok: true; settings: Record<string, unknown> } | SettingsFailure;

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
export function httpAccountSettings(input: ConnectInput): CheckedSettings {
  const http = input.http;
  if (http === undefined) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "http needs --base-url, --auth and --openapi",
    };
  }
  const problem = upstreamUrlProblem(http.baseUrl);
  if (problem !== null) {
    return { ok: false, code: "invalid_settings", message: problem.replace("upstream", "base") };
  }
  const auth = parseHttpAuth(http.auth);
  if (auth === null) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--auth is bearer, basic, header:<name> or query:<name>",
    };
  }
  const parsed = parseOpenApi(http.openapi);
  if (!parsed.ok) return { ok: false, code: "invalid_settings", message: parsed.message };
  if (input.credential === undefined) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "an http account needs its credential (--credential-stdin)",
    };
  }
  return {
    ok: true,
    settings: { transport: "http", baseUrl: http.baseUrl, auth, operations: parsed.operations },
  };
}

/**
 * The settings an MCP passthrough account stores: a remote server's URL, or
 * how to start a local one. Exactly one of the two.
 */
export function mcpSettings(input: ConnectInput): CheckedSettings {
  if ((input.url === undefined) === (input.stdio === undefined)) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "mcp needs either --url <upstream> or --command <path>",
    };
  }
  if (input.url !== undefined) return remoteMcpSettings(input, input.url);
  if (input.oauthClient !== undefined) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--client-id is for remote servers (--url)",
    };
  }
  if (input.oauth === true) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--oauth is for remote servers (--url)",
    };
  }
  const stdio = input.stdio as NonNullable<ConnectInput["stdio"]>;
  if (!stdio.command.startsWith("/")) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--command must be an absolute path; heel never looks it up on PATH",
    };
  }
  const egress = egressAllow(stdio.egress);
  if (!egress.ok) return egress;
  if (!stdio.mounts.every((path) => path.startsWith("/"))) {
    return { ok: false, code: "invalid_settings", message: "--mount paths must be absolute" };
  }
  if (stdio.credentialEnv !== null) {
    const env = checkCredentialEnv(stdio.credentialEnv, false);
    if (!env.ok) return env;
  }
  if (input.credential !== undefined && stdio.credentialEnv === null) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "a local server's credential needs --credential-env <NAME>",
    };
  }
  const delivery = deliverySettings(
    {
      egress: stdio.egress,
      credentialEnv: stdio.credentialEnv,
      credentialHosts: stdio.credentialHosts ?? [],
      credentialAuth: stdio.credentialAuth ?? null,
      credentialDelivery: stdio.credentialDelivery ?? null,
    },
    { npm: false, platform: input.platform ?? process.platform },
  );
  if (!delivery.ok) return delivery;
  return {
    ok: true,
    settings: {
      transport: "stdio",
      command: stdio.command,
      args: stdio.args,
      egress: stdio.egress,
      credentialEnv: stdio.credentialEnv,
      ...delivery.delivery,
      mounts: stdio.mounts,
    },
  };
}

function remoteMcpSettings(input: ConnectInput, url: string): CheckedSettings {
  const problem = upstreamUrlProblem(url);
  if (problem !== null) return { ok: false, code: "invalid_settings", message: problem };
  const oauth = input.oauth === true || input.oauthClient !== undefined;
  if (oauth && input.credential !== undefined) {
    return {
      ok: false,
      code: "invalid_settings",
      message: "--oauth signs in from the Connections page; give no token",
    };
  }
  return {
    ok: true,
    settings: {
      transport: "http",
      url,
      oauth,
      ...(input.publicOnly === true && { publicOnly: true }),
      // The owner's own client: public, so it goes here; its secret goes to the vault.
      ...(input.oauthClient !== undefined && {
        oauthClient: { client_id: input.oauthClient.clientId, source: "owner" },
      }),
    },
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
