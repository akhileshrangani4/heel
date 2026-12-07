import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { isPipePath } from "../admin/pipe-auth.ts";
import {
  type FromHome,
  type GoogleProviderConfig,
  type MicrosoftProviderConfig,
  type NotifyConfig,
  type OidcConfig,
  optionalPath,
  resolveGoogle,
  resolveMicrosoft,
  resolveNotify,
  resolveOidc,
  resolveSiem,
  type SiemConfig,
} from "./integrations.ts";
import type { HeelConfigFile, ListenAddress, LogLevel } from "./schema.ts";

/** heel.yaml resolved into the HeelConfig other modules receive. */

/** The resolved configuration every other module receives. */
export interface HeelConfig {
  home: string;
  /** The file this config came from, or null when built from defaults. */
  configFile: string | null;
  databasePath: string;
  publicUrl: URL;
  /** Whether heel.yaml names `public_url`; unset, it follows `listen.human`. */
  publicUrlSet: boolean;
  /** Null when OAuth for connectors is off; agents then use static tokens only. */
  agentPublicUrl: URL | null;
  listen: { agent: ListenAddress; human: ListenAddress };
  adminSocketPath: string;
  /** The key a client of a Windows admin pipe must prove it can read (ADR 0015); null for a Unix socket. */
  adminKeyFile: string | null;
  vault: { keyFile: string };
  log: { level: LogLevel };
  /** Null on a single-user, passkey-only install. */
  oidc: OidcConfig | null;
  /** Null when drafting is off (I-17). */
  drafting: { baseUrl: URL; model: string; apiKeyFile: string | null } | null;
  /** Approval adapters, in order; empty when none are configured. */
  adapters: { approval: { kind: "jev"; model: string; apiKeyFile: string | null }[] };
  audit: { siem: SiemConfig | null };
  notify: NotifyConfig;
  /** Sandboxes at once; a null `total` means the host-memory default (gateway/sandbox-slots.ts). */
  sandboxes: { perAgent: number; total: number | null };
  /** A cloudflared config heel runs a tunnel with, as an absolute path; null for none. */
  tunnel: { cloudflare: { config: string } | null };
  /** Rule suggestions from what people decide; null when turned off. */
  learning: { decisions: number; days: number } | null;
  /** Null when the operator configured no Google client. */
  providers: { google: GoogleProviderConfig | null; microsoft: MicrosoftProviderConfig | null };
}

/** A server install's home and admin socket. */
export const SERVER_HOME = "/var/lib/heel";
const SERVER_ADMIN_SOCKET = "/run/heel/admin.sock";

/** Pure: resolves relative paths against `home` and renames to camelCase. */
export function resolveConfig(
  file: HeelConfigFile,
  home: string,
  configFile: string | null,
  platform: NodeJS.Platform = process.platform,
): HeelConfig {
  const fromHome: FromHome = (path) => {
    if (isAbsolute(path)) return path;
    return resolve(home, path);
  };
  const publicUrl = file.public_url ?? defaultPublicUrl(file.listen.human.port);
  const socket = adminSocketPath(file.admin_socket, home, fromHome, platform);
  let adminKeyFile: string | null = null;
  if (isPipePath(socket)) adminKeyFile = fromHome("admin-pipe.key");
  return {
    home,
    configFile,
    databasePath: fromHome(file.database),
    publicUrl: new URL(publicUrl),
    publicUrlSet: file.public_url !== undefined,
    agentPublicUrl: optionalUrl(file.agent_public_url),
    listen: { agent: file.listen.agent, human: file.listen.human },
    adminSocketPath: socket,
    adminKeyFile,
    vault: { keyFile: fromHome(file.vault.key_file) },
    log: { level: file.log.level },
    oidc: resolveOidc(file.oidc, new URL(publicUrl), fromHome),
    drafting: resolveDrafting(file.drafting, fromHome),
    adapters: {
      approval: file.adapters.approval.map(({ jev }) => ({
        kind: "jev" as const,
        model: jev.model,
        apiKeyFile: optionalPath(jev.api_key_file, fromHome),
      })),
    },
    audit: { siem: resolveSiem(file.audit.siem, fromHome) },
    notify: resolveNotify(file.notify, new URL(publicUrl), fromHome),
    sandboxes: { perAgent: file.sandboxes.per_agent, total: file.sandboxes.total ?? null },
    tunnel: { cloudflare: resolveCloudflare(file.tunnel.cloudflare, fromHome) },
    learning: resolveLearning(file.learning),
    providers: {
      google: resolveGoogle(file.providers.google, publicUrl, fromHome),
      microsoft: resolveMicrosoft(file.providers.microsoft, publicUrl, fromHome),
    },
  };
}

function defaultPublicUrl(humanPort: number): string {
  // Port 0 (any free port, in tests) has no address to link to; keep the documented default.
  if (humanPort === 0) return "http://localhost:7301";
  return `http://localhost:${humanPort}`;
}

function optionalUrl(url: string | undefined): URL | null {
  if (url === undefined) return null;
  return new URL(url);
}

/**
 * On Windows, a named pipe named for heel's home, so two homes never share
 * one: Node listens on pipes there, not socket files.
 */
export function windowsPipeFor(home: string): string {
  const id = createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 16);
  return `\\\\.\\pipe\\heel-${id}`;
}

function adminSocketPath(
  adminSocket: string | undefined,
  home: string,
  fromHome: FromHome,
  platform: NodeJS.Platform,
): string {
  if (adminSocket !== undefined && isPipePath(adminSocket)) return adminSocket;
  if (adminSocket !== undefined) return fromHome(adminSocket);
  if (platform === "win32") return windowsPipeFor(home);
  if (home === SERVER_HOME) return SERVER_ADMIN_SOCKET;
  return fromHome("admin.sock");
}

function resolveDrafting(
  drafting: HeelConfigFile["drafting"],
  fromHome: FromHome,
): HeelConfig["drafting"] {
  if (drafting === undefined) return null;
  return {
    baseUrl: new URL(drafting.base_url),
    model: drafting.model,
    apiKeyFile: optionalPath(drafting.api_key_file, fromHome),
  };
}

function resolveCloudflare(
  cloudflare: HeelConfigFile["tunnel"]["cloudflare"],
  fromHome: FromHome,
): HeelConfig["tunnel"]["cloudflare"] {
  if (cloudflare === undefined) return null;
  return { config: fromHome(cloudflare.config) };
}

function resolveLearning(learning: HeelConfigFile["learning"]): HeelConfig["learning"] {
  if (!learning.enabled) return null;
  return { decisions: learning.decisions, days: learning.days };
}
