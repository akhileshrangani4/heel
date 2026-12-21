/**
 * The fake upstream's OpenID Connect side (`./oauth-upstream.ts`): what it
 * can be told to do, and the unsigned `id_token` it hands out.
 */

/** How the fake answers OpenID Connect. */
export interface Oidc {
  /** The `id_token` a code's tokens carry when `openid` was asked for: none, good, or from another issuer. */
  idToken: "good" | "wrong_issuer" | "none";
  /** Serves `openid-configuration` with a userinfo endpoint that answers the access token's email. */
  userinfo?: boolean;
  /** Redirects back with `error=invalid_scope` when sign-in asks for `openid`. */
  refuseAtAuthorize?: boolean;
  /** Refuses to register a client whose scope has `openid`. */
  refuseAtRegister?: boolean;
  /** Leaves `scope` out of what `/register` answers, as RFC 7591 allows. */
  registersWithoutScope?: boolean;
}

function jwt(claims: Record<string, unknown>): string {
  return [{ alg: "RS256", typ: "JWT" }, claims, "signature"]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
}

/** The `id_token` a code's tokens carry, or null when the fake sends none. */
export function oidcIdToken(
  oidc: Oidc | null,
  code: { clientId: string; scope: string },
  as: { issuer: string; email: string | undefined },
): string | null {
  if (oidc === null || oidc.idToken === "none" || !code.scope.split(" ").includes("openid")) {
    return null;
  }
  let iss = as.issuer;
  if (oidc.idToken === "wrong_issuer") iss = "https://elsewhere.test";
  return jwt({ iss, aud: code.clientId, sub: "user-1", email: as.email });
}
