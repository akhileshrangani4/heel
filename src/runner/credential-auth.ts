/**
 * Where a sandbox's credential goes in a request, and the pure rewrite that
 * swaps the placeholder the sandbox holds for the real credential there and
 * nowhere else. intercept.ts applies it to each request in a tunnel.
 */
import { randomBytes } from "node:crypto";
import type { Failure } from "../util/result.ts";

/** Where the credential goes in a request. */
export type CredentialAuth =
  /** `Authorization: <scheme> <credential>`, for any of these schemes. */
  | { readonly type: "authorization"; readonly schemes: readonly AuthScheme[] }
  /** One header that carries the credential alone, e.g. `X-Api-Key`. Lower-case. */
  | { readonly type: "header"; readonly name: string };

export type AuthScheme = "bearer" | "token" | "basic";

/** The placeholder every sandbox credential variable carries instead of the credential. */
export const PLACEHOLDER_PREFIX = "heel-placeholder-";

/** A fresh, random placeholder; it means nothing to any upstream. */
export function newPlaceholder(): string {
  return `${PLACEHOLDER_PREFIX}${randomBytes(20).toString("hex")}`;
}

/** Headers that frame a request; never a credential's header. */
const FRAMING_HEADERS = new Set([
  "host",
  "content-type",
  "content-length",
  "transfer-encoding",
  "connection",
  "accept",
  "accept-encoding",
  "te",
  "upgrade",
  "trailer",
  "cookie",
  "proxy-authorization",
]);

/**
 * `bearer`, `basic` or `header:<Name>`, as `--credential-auth` takes it; null
 * for anything else. A query parameter is never accepted: heel would have to
 * rewrite the URL, and the placeholder in a URL is easy to reflect.
 */
export function parseCredentialAuth(text: string): CredentialAuth | null {
  if (text === "bearer" || text === "basic") return { type: "authorization", schemes: [text] };
  const match = /^header:([A-Za-z0-9-]{1,64})$/.exec(text);
  if (match?.[1] === undefined) return null;
  const name = match[1].toLowerCase();
  if (name === "authorization") return { type: "authorization", schemes: ["bearer"] };
  if (FRAMING_HEADERS.has(name)) return null;
  return { type: "header", name };
}

export type RewriteRefusal = "credential_mismatch" | "credential_unusable";

export type RewriteResult =
  | { readonly ok: true; readonly headers: string[]; readonly injected: boolean }
  | Failure<RewriteRefusal>;

/**
 * Pure: `rawHeaders` (name, value, name, value…) with the placeholder in the
 * auth position replaced by `credential`. Nothing else is touched. A refusal
 * never quotes a header or the credential.
 */
export function rewriteAuth(
  rawHeaders: readonly string[],
  auth: CredentialAuth,
  placeholder: string,
  credential: string,
): RewriteResult {
  // A credential that could end the header line would let it write headers of its own.
  if (credential === "" || /[\r\n\0]/.test(credential)) {
    return {
      ok: false,
      code: "credential_unusable",
      message: "the credential can't be put in a header",
    };
  }
  const name = authHeader(auth);
  const at: number[] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]?.toLowerCase() === name) at.push(i);
  }
  if (at.length === 0) return { ok: true, headers: [...rawHeaders], injected: false };
  if (at.length > 1) {
    return { ok: false, code: "credential_mismatch", message: "the request has two auth headers" };
  }
  const index = at[0] as number;
  const value = (rawHeaders[index + 1] ?? "").trim();
  const replaced = replacedValue(value, auth, placeholder, credential);
  if (replaced === undefined) {
    return {
      ok: false,
      code: "credential_mismatch",
      message: "the auth header doesn't hold the sandbox's placeholder",
    };
  }
  const headers = [...rawHeaders];
  headers[index + 1] = replaced;
  return { ok: true, headers, injected: true };
}

/** The header the credential goes in, lower case. */
export function authHeader(auth: CredentialAuth): string {
  if (auth.type === "authorization") return "authorization";
  return auth.name;
}

/** The auth value with the credential for its placeholder; undefined when it has none. */
function replacedValue(
  value: string,
  auth: CredentialAuth,
  placeholder: string,
  credential: string,
): string | undefined {
  if (auth.type === "header") {
    if (value === placeholder) return credential;
    return undefined;
  }
  return rewriteAuthorization(value, auth.schemes, placeholder, credential);
}

function rewriteAuthorization(
  value: string,
  schemes: readonly AuthScheme[],
  placeholder: string,
  credential: string,
): string | undefined {
  const match = /^([A-Za-z]+) +(\S+)$/.exec(value);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  const scheme = match[1];
  const lower = scheme.toLowerCase();
  if (!(schemes as readonly string[]).includes(lower)) return undefined;
  if (lower !== "basic") {
    if (match[2] === placeholder) return `${scheme} ${credential}`;
    return undefined;
  }
  const userinfo = decodeBase64Strict(match[2]);
  if (userinfo === undefined) return undefined;
  const colon = userinfo.indexOf(":");
  if (colon === -1) return undefined;
  const user = userinfo.slice(0, colon);
  const password = userinfo.slice(colon + 1);
  let rewritten: string;
  if (credential.includes(":")) {
    // A credential that is a whole `user:password` replaces the userinfo, from either slot.
    if (user === placeholder && password === "") rewritten = credential;
    else if (password === placeholder && user === "") rewritten = credential;
    else return undefined;
  } else if (password === placeholder && user !== placeholder) {
    rewritten = `${user}:${credential}`;
  } else if (user === placeholder && password !== placeholder) {
    rewritten = `${credential}:${password}`;
  } else {
    return undefined;
  }
  return `${scheme} ${Buffer.from(rewritten, "utf8").toString("base64")}`;
}

/** Base64 that decodes to valid UTF-8 and encodes back to exactly the same text. */
function decodeBase64Strict(text: string): string | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64");
  if (bytes.toString("base64") !== text) return undefined;
  const decoded = bytes.toString("utf8");
  if (Buffer.from(decoded, "utf8").equals(bytes)) return decoded;
  return undefined;
}
