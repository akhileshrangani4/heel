import { isAbsolute, resolve } from "node:path";
import type { HeelConfigFile, ListenAddress, LogLevel } from "./schema.ts";

/**
 * The resolved configuration every other module receives, built from
 * heel.yaml as written: paths resolved against $HEEL_HOME, keys in camelCase.
 */

/** Where the IdP sends people back after sign-in. */
export const OIDC_CALLBACK_PATH = "/auth/oidc/callback";

/** IdP groups that grant each heel role. */
export interface RoleGroups {
  admin: readonly string[];
  member: readonly string[];
}

export interface OidcConfig {
  issuer: URL;
  clientId: string;
  /** Null when only the environment, or nothing (a public client), supplies the secret. */
  clientSecretFile: string | null;
  /** `public_url` + OIDC_CALLBACK_PATH. */
  redirectUri: URL;
  scopes: readonly string[];
  groupsClaim: string;
  roles: RoleGroups;
}

export interface NotifyConfig {
  webPush: { keyFile: string; subject: string };
  email: {
    host: string;
    port: number;
    tls: boolean;
    username: string | null;
    passwordFile: string | null;
    from: string;
  } | null;
  slack: { tokenFile: string } | null;
}

export interface SiemConfig {
  url: URL;
  auth: { header: string; scheme: string; tokenFile: string } | null;
  batchSize: number;
  intervalMs: number;
  timeoutMs: number;
  backlogAlert: { rows: number; ageMs: number };
}

export interface GoogleProviderConfig {
  clientId: string;
  clientSecretFile: string;
  /** `public_url` + GOOGLE_CALLBACK_PATH. */
  redirectUri: URL;
}

/** Where Google sends people back after signing in a Gmail account. */
export const GOOGLE_CALLBACK_PATH = "/oauth/google/callback";

/** Where Microsoft sends people back after signing in an Outlook account. */
export const MICROSOFT_CALLBACK_PATH = "/oauth/microsoft/callback";

export interface MicrosoftProviderConfig extends GoogleProviderConfig {
  tenant: string;
}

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
): HeelConfig {
  const fromHome = (path: string): string => (isAbsolute(path) ? path : resolve(home, path));
  // Port 0 (any free port, in tests) has no address to link to; keep the documented default.
  const humanPort = file.listen.human.port === 0 ? 7301 : file.listen.human.port;
  const publicUrl = file.public_url ?? `http://localhost:${humanPort}`;
  return {
    home,
    configFile,
    databasePath: fromHome(file.database),
    publicUrl: new URL(publicUrl),
    publicUrlSet: file.public_url !== undefined,
    agentPublicUrl: file.agent_public_url === undefined ? null : new URL(file.agent_public_url),
    listen: { agent: file.listen.agent, human: file.listen.human },
    adminSocketPath:
      file.admin_socket !== undefined
        ? fromHome(file.admin_socket)
        : home === SERVER_HOME
          ? SERVER_ADMIN_SOCKET
          : fromHome("admin.sock"),
    vault: { keyFile: fromHome(file.vault.key_file) },
    log: { level: file.log.level },
    oidc: file.oidc ? resolveOidc(file.oidc, new URL(publicUrl), fromHome) : null,
    drafting: file.drafting
      ? {
          baseUrl: new URL(file.drafting.base_url),
          model: file.drafting.model,
          apiKeyFile:
            file.drafting.api_key_file === undefined ? null : fromHome(file.drafting.api_key_file),
        }
      : null,
    adapters: {
      approval: file.adapters.approval.map(({ jev }) => ({
        kind: "jev" as const,
        model: jev.model,
        apiKeyFile: jev.api_key_file === undefined ? null : fromHome(jev.api_key_file),
      })),
    },
    audit: { siem: file.audit.siem ? resolveSiem(file.audit.siem, fromHome) : null },
    notify: resolveNotify(file.notify, new URL(publicUrl), fromHome),
    sandboxes: { perAgent: file.sandboxes.per_agent, total: file.sandboxes.total ?? null },
    tunnel: {
      cloudflare:
        file.tunnel.cloudflare === undefined
          ? null
          : { config: fromHome(file.tunnel.cloudflare.config) },
    },
    learning: file.learning.enabled
      ? { decisions: file.learning.decisions, days: file.learning.days }
      : null,
    providers: {
      google: file.providers.google
        ? {
            clientId: file.providers.google.client_id,
            clientSecretFile: fromHome(file.providers.google.client_secret_file),
            redirectUri: new URL(GOOGLE_CALLBACK_PATH, publicUrl),
          }
        : null,
      microsoft: file.providers.microsoft
        ? {
            clientId: file.providers.microsoft.client_id,
            clientSecretFile: fromHome(file.providers.microsoft.client_secret_file),
            redirectUri: new URL(MICROSOFT_CALLBACK_PATH, publicUrl),
            tenant: file.providers.microsoft.tenant,
          }
        : null,
    },
  };
}

function resolveNotify(
  notify: HeelConfigFile["notify"],
  publicUrl: URL,
  fromHome: (path: string) => string,
): NotifyConfig {
  const { email, slack } = notify;
  return {
    webPush: {
      keyFile: fromHome(notify.web_push.key_file),
      subject: notify.web_push.subject ?? publicUrl.origin,
    },
    email: email
      ? {
          host: email.host,
          port: email.port,
          tls: email.tls,
          username: email.username ?? null,
          passwordFile: email.password_file ? fromHome(email.password_file) : null,
          from: email.from,
        }
      : null,
    slack: slack ? { tokenFile: fromHome(slack.token_file) } : null,
  };
}

function resolveOidc(
  oidc: NonNullable<HeelConfigFile["oidc"]>,
  publicUrl: URL,
  fromHome: (path: string) => string,
): OidcConfig {
  return {
    issuer: new URL(oidc.issuer),
    clientId: oidc.client_id,
    clientSecretFile: oidc.client_secret_file ? fromHome(oidc.client_secret_file) : null,
    redirectUri: new URL(OIDC_CALLBACK_PATH, publicUrl),
    scopes: oidc.scopes,
    groupsClaim: oidc.groups_claim,
    roles: { admin: oidc.roles.admin, member: oidc.roles.member },
  };
}

function resolveSiem(
  siem: NonNullable<HeelConfigFile["audit"]["siem"]>,
  fromHome: (path: string) => string,
): SiemConfig {
  return {
    url: new URL(siem.url),
    auth: siem.auth
      ? {
          header: siem.auth.header,
          scheme: siem.auth.scheme,
          tokenFile: fromHome(siem.auth.token_file),
        }
      : null,
    batchSize: siem.batch_size,
    intervalMs: Math.round(siem.interval_seconds * 1_000),
    timeoutMs: Math.round(siem.timeout_seconds * 1_000),
    backlogAlert: {
      rows: siem.backlog_alert.rows,
      ageMs: Math.round(siem.backlog_alert.minutes * 60_000),
    },
  };
}
