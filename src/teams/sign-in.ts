import { createHash, randomBytes } from "node:crypto";
import type { HeelDb } from "../store/db.ts";
import {
  demoteAndSignOut,
  savePendingSignIn,
  signInUser,
  takePendingSignIn,
} from "../store/oidc-sign-ins.ts";
import type { Failure } from "../util/result.ts";
import type { OidcIdentity, PendingSignIn } from "./oidc.ts";

/**
 * What heel keeps between sending a person to the IdP and their return,
 * and who they are once back.
 *
 * - A pending sign-in is stored under the hash of a random cookie set on the
 *   browser that started it, so the callback completes only in that browser,
 *   and it is used once.
 * - People are matched by their IdP issuer and subject, never by name.
 *   Their role and groups are read again at every sign-in. Someone moved out
 *   of every mapped group can't sign in, loses any admin role and groups, and
 *   their sessions end.
 * - A new person's heel name comes from the IdP, normalized (lower case,
 *   letters, digits, `.`, `_`, `-`). If another user already has it, the
 *   sign-in is refused and an admin decides: names are how admin commands
 *   (`heel user enroll`) find people, so one person must never get another's
 *   by signing in first.
 * - At most MAX_PENDING (src/store/oidc-sign-ins.ts) sign-ins are in progress
 *   at once, so unauthenticated requests can't grow the table without bound.
 */

export function hashBinding(cookie: string): string {
  return createHash("sha256").update(cookie, "utf8").digest("hex");
}

/**
 * Stores a pending sign-in; returns the cookie value that binds it to this
 * browser, or the store's refusal when too many are in progress.
 */
export function savePending(
  db: HeelDb,
  pending: PendingSignIn,
  next: string,
  now: Date,
): { ok: true; cookie: string } | Failure<"too_many_sign_ins"> {
  const cookie = randomBytes(32).toString("base64url");
  const saved = savePendingSignIn(
    db,
    {
      id: hashBinding(cookie),
      state: pending.state,
      nonce: pending.nonce,
      codeVerifier: pending.codeVerifier,
      next,
      expiresAt: pending.expiresAt,
    },
    now,
  );
  if (!saved.ok) return saved;
  return { ok: true, cookie };
}

/** The pending sign-in this browser's cookie names, removed as it is read; null if none is live. */
export function takePending(
  db: HeelDb,
  cookie: string,
  now: Date,
): { pending: PendingSignIn; next: string } | null {
  const row = takePendingSignIn(db, hashBinding(cookie), now);
  if (row === null) return null;
  return {
    pending: {
      state: row.state,
      nonce: row.nonce,
      codeVerifier: row.codeVerifier,
      expiresAt: row.expiresAt,
    },
    next: row.next,
  };
}

export type SignInRefusal =
  /** None of the person's groups is mapped to a role. */
  | "no_role"
  /** The heel user for this identity is disabled. */
  | "disabled"
  /** The IdP's name for a new person is another user's, or isn't usable as a name. */
  | "name_unavailable";

/** A heel user name from an IdP name: NFKC, lower case, `[a-z0-9._-]`, 1 to 64 characters; null if none is left. */
export function userNameFrom(raw: string): string | null {
  const name = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/@.*$/, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64);
  if (name === "") return null;
  return name;
}

/** The subject heel stores: issuer and subject together, so two IdPs never share a person. */
export function subjectKey(identity: Pick<OidcIdentity, "issuer" | "subject">): string {
  return `${identity.issuer} ${identity.subject}`;
}

/**
 * The heel user for a signed-in identity, created on first sign-in. A new
 * user's name is the identity's display name, made unique with a number when
 * another user already has it.
 */
export function userForIdentity(
  db: HeelDb,
  orgId: string,
  identity: OidcIdentity,
  now: Date,
): { ok: true; userId: string } | { ok: false; reason: SignInRefusal } {
  const key = subjectKey(identity);
  if (identity.role === null) {
    // Out of every mapped group: no admin role, no groups, and no live session left.
    demoteAndSignOut(db, orgId, key, now);
    return { ok: false, reason: "no_role" };
  }
  const signedIn = signInUser(
    db,
    orgId,
    {
      subject: key,
      role: identity.role,
      groups: identity.groups,
      email: identity.email,
      name: userNameFrom(identity.name),
    },
    now,
  );
  if (!signedIn.ok) return { ok: false, reason: signedIn.code };
  return signedIn;
}
