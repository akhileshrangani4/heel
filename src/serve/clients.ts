import { join } from "node:path";
import { JevAdapter } from "../adapters/jev.ts";
import type {
  GoogleProviderConfig,
  MicrosoftProviderConfig,
  OidcConfig,
} from "../config/integrations.ts";
import type { HeelConfig } from "../config/resolve.ts";
import { GOOGLE_CLIENT_SECRET_ENV, type GoogleClient } from "../definitions/google/oauth.ts";
import {
  MICROSOFT_CLIENT_SECRET_ENV,
  type MicrosoftClient,
} from "../definitions/microsoft/oauth.ts";
import type { ApprovalAdapter } from "../gateway/pipeline/ports.ts";
import { OidcClient, type OidcDiscovery, oidcSettings } from "../teams/oidc.ts";
import { loadSecret } from "../vault/secret-file.ts";

export interface ProviderClients {
  google: GoogleClient | null;
  microsoft: MicrosoftClient | null;
}

export function loadProviderClients(
  config: HeelConfig,
  env: Readonly<Record<string, string | undefined>>,
): ProviderClients {
  const { google, microsoft } = config.providers;
  return {
    google: loadGoogleClient(google, env),
    microsoft: loadMicrosoftClient(microsoft, env),
  };
}

function loadGoogleClient(
  google: GoogleProviderConfig | null,
  env: Readonly<Record<string, string | undefined>>,
): GoogleClient | null {
  if (google === null) return null;
  return {
    clientId: google.clientId,
    clientSecret: loadSecret(env, GOOGLE_CLIENT_SECRET_ENV, google.clientSecretFile),
    redirectUri: google.redirectUri,
  };
}

function loadMicrosoftClient(
  microsoft: MicrosoftProviderConfig | null,
  env: Readonly<Record<string, string | undefined>>,
): MicrosoftClient | null {
  if (microsoft === null) return null;
  return {
    clientId: microsoft.clientId,
    clientSecret: loadSecret(env, MICROSOFT_CLIENT_SECRET_ENV, microsoft.clientSecretFile),
    redirectUri: microsoft.redirectUri,
    tenant: microsoft.tenant,
  };
}

/** HEEL_TYPESAFE_API_KEY, or the key file, for the Jev approval adapter. */
export const TYPESAFE_API_KEY_ENV = "HEEL_TYPESAFE_API_KEY";

/**
 * The approval adapters from heel.yaml (`adapters.approval`). Like a
 * provider client, a configured adapter whose key is missing stops the boot.
 */
export function loadApprovalAdapters(
  config: HeelConfig,
  env: Readonly<Record<string, string | undefined>>,
): ApprovalAdapter[] {
  return config.adapters.approval.map(
    (adapter) =>
      new JevAdapter({
        model: adapter.model,
        apiKey: loadSecret(
          env,
          TYPESAFE_API_KEY_ENV,
          adapter.apiKeyFile ?? join(config.home, "typesafe-api-key"),
        ).reveal(),
      }),
  );
}

/**
 * Team sign-in: the IdP client is discovered on first use, so heel
 * starts even while the IdP is unreachable; a failed discovery is retried on
 * the next sign-in. The client secret is read here, at boot, so a missing or
 * loosely permissioned secret file stops `heel serve` instead of quietly
 * signing in as a public client.
 */
export function teamSignIn(
  config: OidcConfig | null,
  env: Readonly<Record<string, string | undefined>>,
  now: () => Date,
): { client: () => Promise<OidcDiscovery>; name: string } | null {
  if (config === null) return null;
  const settings = oidcSettings(config, env);
  let client: Promise<OidcDiscovery> | null = null;
  return {
    name: config.issuer.hostname,
    client: () => {
      client ??= OidcClient.discover(settings, { now }).then(
        (discovered) => {
          if (!discovered.ok) client = null;
          return discovered;
        },
        (error: unknown) => {
          // A rejection is retried on the next sign-in too, not cached.
          client = null;
          throw error;
        },
      );
      return client;
    },
  };
}
