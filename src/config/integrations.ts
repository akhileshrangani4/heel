import type { HeelConfigFile } from "./schema.ts";

/**
 * heel.yaml's settings for the services heel works with besides the accounts
 * it guards: team sign-in, notifications, a SIEM, and the Google and Microsoft
 * clients that sign mail accounts in. An optional one is null when heel.yaml
 * leaves it out.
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

/** A path from heel.yaml, resolved against heel's home. */
export type FromHome = (path: string) => string;

export function optionalPath(path: string | undefined, fromHome: FromHome): string | null {
  if (path === undefined) return null;
  return fromHome(path);
}

export function resolveGoogle(
  google: HeelConfigFile["providers"]["google"],
  publicUrl: string,
  fromHome: FromHome,
): GoogleProviderConfig | null {
  if (google === undefined) return null;
  return {
    clientId: google.client_id,
    clientSecretFile: fromHome(google.client_secret_file),
    redirectUri: new URL(GOOGLE_CALLBACK_PATH, publicUrl),
  };
}

export function resolveMicrosoft(
  microsoft: HeelConfigFile["providers"]["microsoft"],
  publicUrl: string,
  fromHome: FromHome,
): MicrosoftProviderConfig | null {
  if (microsoft === undefined) return null;
  return {
    clientId: microsoft.client_id,
    clientSecretFile: fromHome(microsoft.client_secret_file),
    redirectUri: new URL(MICROSOFT_CALLBACK_PATH, publicUrl),
    tenant: microsoft.tenant,
  };
}

/**
 * The VAPID contact when the public URL can't be one. Push services take
 * only an `https:` or `mailto:` subject (RFC 8292), and Apple's also refuses
 * a loopback host, so an approval page on `http://localhost` would fail every
 * push. heel's project site stands in, as the people to contact about it.
 */
export const FALLBACK_PUSH_SUBJECT = "https://useheel.dev";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The public URL's origin when a push service accepts it as a contact, else heel's site. */
export function defaultPushSubject(publicUrl: URL): string {
  if (publicUrl.protocol !== "https:") return FALLBACK_PUSH_SUBJECT;
  const host = publicUrl.hostname;
  if (LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost")) return FALLBACK_PUSH_SUBJECT;
  return publicUrl.origin;
}

export function resolveNotify(
  notify: HeelConfigFile["notify"],
  publicUrl: URL,
  fromHome: FromHome,
): NotifyConfig {
  return {
    webPush: {
      keyFile: fromHome(notify.web_push.key_file),
      subject: notify.web_push.subject ?? defaultPushSubject(publicUrl),
    },
    email: resolveEmail(notify.email, fromHome),
    slack: resolveSlack(notify.slack, fromHome),
  };
}

function resolveEmail(
  email: HeelConfigFile["notify"]["email"],
  fromHome: FromHome,
): NotifyConfig["email"] {
  if (email === undefined) return null;
  return {
    host: email.host,
    port: email.port,
    tls: email.tls,
    username: email.username ?? null,
    passwordFile: optionalPath(email.password_file, fromHome),
    from: email.from,
  };
}

function resolveSlack(
  slack: HeelConfigFile["notify"]["slack"],
  fromHome: FromHome,
): NotifyConfig["slack"] {
  if (slack === undefined) return null;
  return { tokenFile: fromHome(slack.token_file) };
}

export function resolveOidc(
  oidc: HeelConfigFile["oidc"],
  publicUrl: URL,
  fromHome: FromHome,
): OidcConfig | null {
  if (oidc === undefined) return null;
  return {
    issuer: new URL(oidc.issuer),
    clientId: oidc.client_id,
    clientSecretFile: optionalPath(oidc.client_secret_file, fromHome),
    redirectUri: new URL(OIDC_CALLBACK_PATH, publicUrl),
    scopes: oidc.scopes,
    groupsClaim: oidc.groups_claim,
    roles: { admin: oidc.roles.admin, member: oidc.roles.member },
  };
}

export function resolveSiem(
  siem: HeelConfigFile["audit"]["siem"],
  fromHome: FromHome,
): SiemConfig | null {
  if (siem === undefined) return null;
  return {
    url: new URL(siem.url),
    auth: resolveSiemAuth(siem.auth, fromHome),
    batchSize: siem.batch_size,
    intervalMs: Math.round(siem.interval_seconds * 1_000),
    timeoutMs: Math.round(siem.timeout_seconds * 1_000),
    backlogAlert: {
      rows: siem.backlog_alert.rows,
      ageMs: Math.round(siem.backlog_alert.minutes * 60_000),
    },
  };
}

function resolveSiemAuth(
  auth: NonNullable<HeelConfigFile["audit"]["siem"]>["auth"],
  fromHome: FromHome,
): SiemConfig["auth"] {
  if (auth === undefined) return null;
  return { header: auth.header, scheme: auth.scheme, tokenFile: fromHome(auth.token_file) };
}
