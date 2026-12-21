import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import { type Detected, detectAuth } from "../../definitions/mcp/detect-auth.ts";
import { UPSTREAM_CALLBACK_PATH } from "../../definitions/mcp/upstream-oauth.ts";
import { signInSetupFor } from "../../definitions/sign-in-setup.ts";
import type { KeyCheck } from "../../vault/key-check.ts";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  changedHeel,
  configFrom,
  deliveryFlag,
  EXIT,
  parseOrUsage,
  RefusedError,
  readCredential,
  UsageError,
} from "../common.ts";
import { done, hint, type Paint, paint, warn } from "../style.ts";

const ConnectedAccountResult = z.object({
  alias: z.string(),
  provider: z.string(),
  status: z.string(),
  /** For accounts that sign in from the Connections page: whether heel has the client for it. */
  signIn: z.enum(["ready", "needs_setup"]).nullable().default(null),
});

/**
 * `heel connect`. A static credential comes from stdin, never argv, so it
 * stays out of shell history and the process list.
 */
/** What the service says about the key; null without a key or a way to check it. */
async function checkedKey(
  io: CliIo,
  provider: string,
  credential: { value: string } | undefined,
): Promise<KeyCheck | null> {
  if (credential === undefined || io.checkKey === undefined) return null;
  return io.checkKey(provider, credential.value);
}

/** Pure: an account that isn't ready yet says what it is waiting for. */
function stateNote(p: Paint, account: { status: string; signIn: string | null }): string {
  if (account.status === "active") return "";
  if (account.signIn !== null) return p.amber(" (needs sign-in)");
  return p.amber(` (${account.status.replaceAll("_", " ")})`);
}

/** The OpenAPI document `--openapi` names, read whole; empty without one. */
function openapiText(path: string | undefined): string {
  if (path === undefined) return "";
  return readFileSync(path, "utf8");
}

/** Pure: what heel found out about a server's sign-in, as one line; empty when it wasn't asked. */
function detectedNote(p: Paint, detected: Detected | null, publicUrl: string | URL): string {
  if (detected?.kind === "oauth") {
    const connections = new URL("/connections", publicUrl);
    return `${hint(p, "Found", `the server signs in with OAuth: sign in at ${connections}`)}\n`;
  }
  if (detected?.kind === "none") return `${hint(p, "Found", "the server needs no sign-in")}\n`;
  return "";
}

/**
 * Asks a remote MCP server how it signs in, when the command doesn't say
 * (`--oauth` or `--credential-stdin`). A server that takes a key, or one heel
 * couldn't reach, is refused: "couldn't tell" never becomes "no sign-in". The
 * operator may name a local server here, so this fetch isn't held to public hosts.
 */
async function signInOf(
  io: CliIo,
  values: {
    url?: string;
    oauth?: boolean;
    "credential-stdin"?: boolean;
    command?: string;
    "client-id"?: string;
  },
  provider: string,
): Promise<Detected | null> {
  const { url } = values;
  if (provider !== "mcp" || url === undefined || !URL.canParse(url)) return null;
  if (values.oauth === true || values["credential-stdin"] === true) return null;
  // An OAuth app of the owner's own says how it signs in.
  if (values["client-id"] !== undefined) return null;
  if (values.command !== undefined) return null;
  const detected = await detectAuth(url, io.fetch ?? fetch);
  if (detected.kind === "key") {
    throw new RefusedError(
      `${url} takes a key or token: pipe it in with --credential-stdin. Nothing was connected.`,
    );
  }
  if (detected.kind === "unknown") {
    throw new RefusedError(
      `heel couldn't reach ${url} to see how it signs in. Check the URL, or say how with --oauth or --credential-stdin. Nothing was connected.`,
    );
  }
  return detected;
}

/**
 * The OAuth app the owner registered with a remote MCP server's service
 * (`--client-id`, and `--client-secret-stdin` for one with a secret), or
 * null without one. The secret comes from stdin, like a key, never argv.
 */
async function ownClient(
  io: CliIo,
  values: {
    url?: string;
    command?: string;
    "client-id"?: string;
    "client-secret-stdin"?: boolean;
    "credential-stdin"?: boolean;
  },
): Promise<{ clientId: string; clientSecret?: string } | null> {
  const clientId = values["client-id"];
  const withSecret = values["client-secret-stdin"] === true;
  if (clientId === undefined) {
    if (withSecret) throw new UsageError("--client-secret-stdin needs --client-id <id>");
    return null;
  }
  if (clientId === "") throw new UsageError("--client-id needs the app's client id");
  if (values.url === undefined || values.command !== undefined) {
    throw new UsageError("--client-id is for remote MCP servers (--url)");
  }
  if (values["credential-stdin"] === true) {
    throw new UsageError(
      "--client-id signs in with OAuth; give no --credential-stdin, and pass a client secret with --client-secret-stdin",
    );
  }
  if (!withSecret) return { clientId };
  const clientSecret = await readCredential(io, {
    name: "client secret",
    flag: "--client-secret-stdin",
  });
  return { clientId, clientSecret };
}

export async function connectCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: {
        ...CONFIG_OPTION,
        as: { type: "string" },
        owner: { type: "string" },
        url: { type: "string" },
        oauth: { type: "boolean" },
        "client-id": { type: "string" },
        "client-secret-stdin": { type: "boolean" },
        command: { type: "string" },
        arg: { type: "string", multiple: true },
        egress: { type: "string", multiple: true },
        mount: { type: "string", multiple: true },
        "credential-env": { type: "string" },
        "credential-host": { type: "string", multiple: true },
        "credential-auth": { type: "string" },
        "credential-delivery": { type: "string" },
        "credential-stdin": { type: "boolean" },
        "base-url": { type: "string" },
        auth: { type: "string" },
        openapi: { type: "string" },
        bin: { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  const [provider, cliCommand, ...extra] = positionals;
  if (provider === undefined) throw new UsageError("missing provider");
  if (provider !== "cli" && cliCommand !== undefined) {
    throw new UsageError(`unexpected argument "${cliCommand}"`);
  }
  if (extra.length > 0) throw new UsageError(`unexpected argument "${extra[0]}"`);
  if (provider === "cli" && (cliCommand === undefined || values.bin === undefined)) {
    throw new UsageError("heel connect cli <command> --bin <absolute path> --as <alias>");
  }
  if (values.as === undefined) throw new UsageError("missing --as <alias>");
  const config = configFrom(io, values.config);
  const delivery = deliveryFlag(values["credential-delivery"]);
  const sandboxed = provider === "cli" || values.command !== undefined;
  if (
    !sandboxed &&
    (delivery !== null ||
      values["credential-host"] !== undefined ||
      values["credential-auth"] !== undefined)
  ) {
    throw new UsageError(
      "--credential-host, --credential-auth and --credential-delivery are for heel connect cli and local MCP servers (--command)",
    );
  }
  const credentialFlags = {
    credentialHosts: values["credential-host"] ?? [],
    credentialAuth: values["credential-auth"] ?? null,
    ...(delivery !== null && { credentialDelivery: delivery }),
  };
  const oauthClient = await ownClient(io, values);
  const detected = await signInOf(io, values, provider);
  let credential: { type: "static"; value: string } | undefined;
  if (values["credential-stdin"]) {
    const value = await readCredential(io);
    credential = { type: "static", value };
  }
  // A key the service turns down is never stored; one heel couldn't check is, with a note.
  const checked = await checkedKey(io, provider, credential);
  if (checked?.status === "rejected") throw new RefusedError(checked.message);
  const params = {
    provider,
    alias: values.as,
    ...(values.owner !== undefined && { owner: values.owner }),
    ...(values.url !== undefined && { url: values.url }),
    ...((values.oauth === true || detected?.kind === "oauth" || oauthClient !== null) && {
      oauth: true,
    }),
    ...(oauthClient !== null && { oauthClient }),
    ...(provider === "cli" && {
      cli: {
        command: cliCommand as string,
        bin: values.bin as string,
        egress: values.egress ?? [],
        credentialEnv: values["credential-env"] ?? null,
        ...credentialFlags,
      },
    }),
    ...(values.command !== undefined && {
      stdio: {
        command: values.command,
        args: values.arg ?? [],
        egress: values.egress ?? [],
        credentialEnv: values["credential-env"] ?? null,
        ...credentialFlags,
        mounts: values.mount ?? [],
      },
    }),
    ...(provider === "http" && {
      http: {
        baseUrl: values["base-url"] ?? "",
        auth: values.auth ?? "",
        openapi: openapiText(values.openapi),
      },
    }),
    ...(credential !== undefined && { credential }),
  };
  const account = ConnectedAccountResult.parse(
    await admin(config, { method: "account.connect", params }),
  );
  const p = paint(io.color === true);
  io.stdout.write(
    `${done(p, `Connected ${account.provider} as ${account.alias}${stateNote(p, account)}`)}\n${detectedNote(p, detected, config.publicUrl)}${changedHeel(p, config)}\n`,
  );
  if (checked?.status === "unchecked") io.stderr.write(`${warn(p, checked.message)}\n`);
  if (oauthClient !== null) {
    const callback = new URL(UPSTREAM_CALLBACK_PATH, config.publicUrl);
    io.stdout.write(
      `${hint(p, "Redirect URI", `${callback}: list it in your OAuth app's settings at the service`)}\n`,
    );
  }
  const setup = signInSetupFor(account.provider);
  if (account.signIn === "needs_setup" && setup !== null) {
    io.stdout.write(
      `${warn(p, `To sign in, set ${setup.configKey} in heel.yaml and restart heel: ${setup.docsUrl}`)}\n`,
    );
  } else if (account.signIn === "ready") {
    io.stdout.write(
      `${hint(p, "Next", `sign in at ${new URL("/connections", config.publicUrl)}`)}\n`,
    );
  }
  return EXIT.ok;
}
