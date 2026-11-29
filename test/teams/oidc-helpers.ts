import { expect } from "vitest";
import type { RoleGroups } from "../../src/config/integrations.ts";
import {
  OidcClient,
  type OidcClientOptions,
  type OidcErrorCode,
  type OidcFailure,
  type OidcIdentity,
  type OidcSettings,
} from "../../src/teams/oidc.ts";

export const ROLES: RoleGroups = { admin: ["heel-admins"], member: ["engineering", "support"] };

export async function discover(
  settings: OidcSettings,
  options?: OidcClientOptions,
): Promise<OidcClient> {
  const discovered = await OidcClient.discover(settings, options);
  if (!discovered.ok) throw new Error(`expected discovery to succeed: ${discovered.message}`);
  return discovered.client;
}

export async function identityOf(
  completed: Promise<{ ok: true; identity: OidcIdentity } | OidcFailure>,
): Promise<OidcIdentity> {
  const result = await completed;
  if (!result.ok) throw new Error(`expected the sign-in to succeed: ${result.code}`);
  return result.identity;
}

export async function expectOidcError(
  promise: Promise<{ ok: true } | OidcFailure>,
  code: OidcErrorCode,
): Promise<OidcFailure> {
  const result = await promise;
  expect(result).toMatchObject({ ok: false, code });
  return result as OidcFailure;
}
