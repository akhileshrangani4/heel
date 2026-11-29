import * as oidc from "openid-client";
import type { OidcConfig } from "../config/integrations.ts";
import { isLoopbackUrl } from "../config/schema.ts";
import type { UserRole } from "../store/directory.ts";
import type { Failure } from "../util/result.ts";
import { Secret } from "../vault/secret.ts";
import { loadSecret } from "../vault/secret-file.ts";
import { type GroupsClaim, readGroupsClaim, roleForGroups } from "./roles.ts";

/**
 * The OIDC relying party for team sign-in: discovery,
 * the authorization-code flow with PKCE (S256), and ID token validation —
 * issuer, audience, nonce, expiry, and the signature against the issuer's
 * JWKS. This is a library: the caller stores the pending sign-in in the human
 * plane's session and mounts the callback at `OidcConfig.redirectUri`.
 *
 * An OIDC sign-in never decides anything; every decision still needs a fresh
 * passkey assertion (I-56). This module only answers "who is this, and what
 * role do their groups grant?".
 */

/** Environment variable that carries the client secret; it beats `client_secret_file`. */
export const OIDC_CLIENT_SECRET_ENV = "HEEL_OIDC_CLIENT_SECRET";

/** How long a person has to finish signing in at the IdP. */
export const SIGN_IN_TTL_MS = 10 * 60 * 1_000;

/** Seconds; applies to discovery, JWKS, token and userinfo requests. */
const IDP_TIMEOUT_SECONDS = 10;

export type OidcErrorCode =
  /** The issuer's discovery document could not be fetched or is unusable. */
  | "discovery_failed"
  /** The issuer does not advertise S256 PKCE; heel never signs in without it. */
  | "pkce_unsupported"
  /** The pending sign-in is older than SIGN_IN_TTL_MS. */
  | "sign_in_expired"
  /** The IdP sent the person back with an OAuth error (e.g. access_denied). */
  | "idp_error"
  /** The IdP's token endpoint refused the code (e.g. a PKCE verifier mismatch). */
  | "token_exchange_failed"
  /** The callback or the ID token failed validation (state, iss, aud, nonce, exp, signature). */
  | "response_invalid"
  /** The groups claim exists but is not a string or a list of strings. */
  | "groups_malformed"
  /** A request to the IdP failed in a way openid-client doesn't classify (a network fault). */
  | "unavailable";

/**
 * Messages name the IdP or the claim, never a token or the client secret. A
 * failed request keeps the error it came from in `cause`, for the log only.
 */
export type OidcFailure = Failure<OidcErrorCode> & { cause?: unknown };

/** A client ready to sign people in, or why the issuer can't be used. */
export type OidcDiscovery = { ok: true; client: OidcClient } | OidcFailure;

export interface OidcSettings
  extends Pick<
    OidcConfig,
    "issuer" | "clientId" | "redirectUri" | "scopes" | "groupsClaim" | "roles"
  > {
  /** Null for a public client, which relies on PKCE alone. */
  clientSecret: Secret | null;
}

/**
 * Builds client settings from heel.yaml's `oidc:` section. The secret comes
 * from HEEL_OIDC_CLIENT_SECRET, else `client_secret_file`; with neither, heel
 * is a public client. A configured file that is missing or loosely permissioned
 * throws SecretFileError rather than silently downgrading to a public client.
 */
export function oidcSettings(
  config: OidcConfig,
  env: Readonly<Record<string, string | undefined>>,
): OidcSettings {
  const fromEnv = env[OIDC_CLIENT_SECRET_ENV];
  let clientSecret: Secret | null = null;
  if (fromEnv !== undefined && fromEnv !== "") clientSecret = new Secret(fromEnv);
  else if (config.clientSecretFile !== null) {
    clientSecret = loadSecret(env, OIDC_CLIENT_SECRET_ENV, config.clientSecretFile);
  }
  return {
    issuer: config.issuer,
    clientId: config.clientId,
    redirectUri: config.redirectUri,
    scopes: config.scopes,
    groupsClaim: config.groupsClaim,
    roles: config.roles,
    clientSecret,
  };
}

/**
 * What the human plane must keep, server-side, between redirecting a person
 * to the IdP and handling the callback. All three values are secrets: never
 * put them in a cookie the browser can read or in a log.
 */
export interface PendingSignIn {
  state: string;
  nonce: string;
  codeVerifier: string;
  expiresAt: Date;
}

export interface SignInStart {
  authorizationUrl: URL;
  pending: PendingSignIn;
}

/** Who signed in, and what their IdP groups grant. */
export interface OidcIdentity {
  issuer: string;
  subject: string;
  /** For display and as the heel user name: preferred_username, then name, email, sub. */
  name: string;
  email: string | null;
  groups: string[];
  /** Null when no group is mapped to a role: the person may not sign in. */
  role: UserRole | null;
}

export interface OidcClientOptions {
  now?: () => Date;
}

function stringClaim(claims: Readonly<Record<string, unknown>>, name: string): string | null {
  const value = claims[name];
  if (typeof value === "string" && value !== "") return value;
  return null;
}

/** An address the IdP hasn't verified could be anyone's; notifications would go there. */
function verifiedEmail(claims: Readonly<Record<string, unknown>>): string | null {
  if (claims["email_verified"] !== true) return null;
  return stringClaim(claims, "email");
}

function claimedGroups(claim: GroupsClaim): string[] {
  if (claim.state === "present") return claim.groups;
  return [];
}

/** A public client has no secret to authenticate to the token endpoint with. */
function clientAuth(clientSecret: Secret | null): oidc.ClientAuth {
  if (clientSecret) return oidc.ClientSecretBasic(clientSecret.reveal());
  return oidc.None();
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Pure: the display name heel uses for a set of claims. */
export function displayName(claims: Readonly<Record<string, unknown>>, subject: string): string {
  return (
    stringClaim(claims, "preferred_username") ??
    stringClaim(claims, "name") ??
    stringClaim(claims, "email") ??
    subject
  );
}

/** What an openid-client error means: a bad or refused response, or the IdP being unreachable. */
function grantFailure(error: unknown): OidcFailure {
  if (error instanceof oidc.AuthorizationResponseError) {
    return { ok: false, code: "idp_error", message: `the IdP returned ${error.error}` };
  }
  if (error instanceof oidc.ResponseBodyError) {
    return {
      ok: false,
      code: "token_exchange_failed",
      message: `the IdP refused the code: ${error.error}`,
    };
  }
  if (error instanceof oidc.ClientError) {
    return { ok: false, code: "response_invalid", message: error.message };
  }
  const message = `the IdP request failed: ${messageOf(error)}`;
  return { ok: false, code: "unavailable", message, cause: error };
}

export class OidcClient {
  readonly #config: oidc.Configuration;
  readonly #settings: OidcSettings;
  readonly #now: () => Date;

  private constructor(config: oidc.Configuration, settings: OidcSettings, now: () => Date) {
    this.#config = config;
    this.#settings = settings;
    this.#now = now;
  }

  /**
   * Fetches the issuer's discovery document and builds a client. ID token
   * signatures are always checked against the issuer's JWKS, even though the
   * token arrives over TLS from the token endpoint.
   */
  static async discover(
    settings: OidcSettings,
    options: OidcClientOptions = {},
  ): Promise<OidcDiscovery> {
    const execute: Array<(config: oidc.Configuration) => void> = [oidc.enableNonRepudiationChecks];
    // Config validation already limits plain http to loopback issuers.
    if (settings.issuer.protocol === "http:" && isLoopbackUrl(settings.issuer)) {
      execute.push(oidc.allowInsecureRequests);
    }
    const auth = clientAuth(settings.clientSecret);
    let config: oidc.Configuration;
    try {
      config = await oidc.discovery(settings.issuer, settings.clientId, undefined, auth, {
        execute,
        timeout: IDP_TIMEOUT_SECONDS,
      });
    } catch (error) {
      return {
        ok: false,
        code: "discovery_failed",
        message: `could not discover ${settings.issuer.href}: ${messageOf(error)}`,
        cause: error,
      };
    }
    if (!config.serverMetadata().supportsPKCE("S256")) {
      return {
        ok: false,
        code: "pkce_unsupported",
        message: `${settings.issuer.href} does not advertise S256 in code_challenge_methods_supported`,
      };
    }
    return {
      ok: true,
      client: new OidcClient(config, settings, options.now ?? (() => new Date())),
    };
  }

  /** Starts a sign-in: the URL to redirect the person to, and what to keep until they return. */
  async beginSignIn(): Promise<SignInStart> {
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const authorizationUrl = oidc.buildAuthorizationUrl(this.#config, {
      redirect_uri: this.#settings.redirectUri.href,
      response_type: "code",
      scope: this.#settings.scopes.join(" "),
      code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: "S256",
      state,
      nonce,
    });
    const expiresAt = new Date(this.#now().getTime() + SIGN_IN_TTL_MS);
    return { authorizationUrl, pending: { state, nonce, codeVerifier, expiresAt } };
  }

  /**
   * Finishes a sign-in from the callback URL the IdP redirected to. Validates
   * state, exchanges the code with the PKCE verifier, and validates the ID
   * token; then maps the groups claim to a role. Groups are read from the ID
   * token, or from userinfo when the ID token doesn't carry the claim.
   */
  async completeSignIn(
    callbackUrl: URL,
    pending: PendingSignIn,
  ): Promise<{ ok: true; identity: OidcIdentity } | OidcFailure> {
    if (this.#now().getTime() >= pending.expiresAt.getTime()) {
      return {
        ok: false,
        code: "sign_in_expired",
        message: "the sign-in took too long; start again",
      };
    }
    let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>;
    try {
      tokens = await oidc.authorizationCodeGrant(this.#config, callbackUrl, {
        pkceCodeVerifier: pending.codeVerifier,
        expectedState: pending.state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      });
    } catch (error) {
      return grantFailure(error);
    }
    const claims = tokens.claims();
    if (!claims) {
      return { ok: false, code: "response_invalid", message: "the IdP returned no ID token" };
    }

    let groupsClaim = readGroupsClaim(claims, this.#settings.groupsClaim);
    if (groupsClaim.state === "absent" && this.#config.serverMetadata().userinfo_endpoint) {
      let userinfo: oidc.UserInfoResponse;
      try {
        userinfo = await oidc.fetchUserInfo(this.#config, tokens.access_token, claims.sub);
      } catch (error) {
        return grantFailure(error);
      }
      groupsClaim = readGroupsClaim(userinfo, this.#settings.groupsClaim);
    }
    if (groupsClaim.state === "malformed") {
      return {
        ok: false,
        code: "groups_malformed",
        message: `the "${this.#settings.groupsClaim}" claim is not a list of group names`,
      };
    }
    const groups = claimedGroups(groupsClaim);
    return {
      ok: true,
      identity: {
        issuer: claims.iss,
        subject: claims.sub,
        name: displayName(claims, claims.sub),
        email: verifiedEmail(claims),
        groups,
        role: roleForGroups(groups, this.#settings.roles),
      },
    };
  }
}
