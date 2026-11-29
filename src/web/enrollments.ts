import { createHash, randomBytes } from "node:crypto";
import type { HeelDb } from "../store/db.ts";
import { findOpenEnrollment, type OpenEnrollment, saveEnrollment } from "../store/enrollments.ts";
import { userHasPasskey } from "../store/passkeys.ts";
import { findPersonNamed } from "../store/people.ts";
import { relyingPartyFor } from "./passkeys.ts";

/** How long a `heel user enroll` link stays valid. */
export const ENROLLMENT_TTL_MS = 15 * 60_000;
/**
 * How long a recovery link waits before it works. A local agent can run
 * `heel user enroll` on a same-user install; the wait gives the person time
 * to see the link on the approval page and cancel it.
 */
export const RECOVERY_DELAY_MS = 24 * 60 * 60_000;
/** How long a recovery link stays usable once it starts working. */
export const RECOVERY_WINDOW_MS = 24 * 60 * 60_000;

/** Pure: lower-case hex SHA-256 of an enrollment link token; only the hash is stored. */
export function hashEnrollmentToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export interface Enrollment {
  url: string;
  expiresAt: Date;
  /** For a recovery link, when it starts working; null when it works at once. */
  activeFrom: Date | null;
}

export class EnrollmentError extends Error {
  override readonly name = "EnrollmentError";
  readonly code: "unknown_user" | "user_disabled";

  constructor(code: "unknown_user" | "user_disabled", message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * A one-time link that adds a passkey for a user, valid 15 minutes.
 *
 * - **First passkey:** `heel user enroll <user>` over the admin socket.
 * - **Another device:** from the approval page, after the person confirms with
 *   a passkey they already have (`afterPasskey`). Works at once.
 * - **Recovery:** `heel user enroll`, or an admin on the People page, for
 *   someone who already has a passkey.
 *   It works only after `RECOVERY_DELAY_MS`, and the approval page shows it
 *   with a way to cancel, so an agent that can run `heel` can't quietly add
 *   a passkey of its own.
 *
 * No agent-plane route creates one (I-58).
 */
export function createEnrollment(
  db: HeelDb,
  input: {
    orgId: string;
    userName: string;
    publicUrl: URL;
    now: Date;
    afterPasskey?: boolean;
    /**
     * A passkey for an old address counts too (links made in the web app):
     * after `public_url` changes, nobody else may skip the day's wait by
     * making a link for someone who hasn't enrolled at the new address yet.
     */
    anyPasskeyIsRecovery?: boolean;
  },
): Enrollment {
  const user = findPersonNamed(db, input.orgId, input.userName);
  if (user === null) {
    throw new EnrollmentError("unknown_user", `no user named "${input.userName}"`);
  }
  if (user.disabledAt !== null) {
    throw new EnrollmentError("user_disabled", `user "${input.userName}" is disabled`);
  }
  // On the host, only a passkey that works at this address counts: after
  // public_url changes, the old ones can't sign in here, so enrolling isn't
  // recovery. A link made in the web app counts any passkey (another person
  // makes it, so it always waits).
  const hasPasskey = userHasPasskey(db, input.orgId, user.id, countedRpId(input));
  const recovery = hasPasskey && input.afterPasskey !== true;
  const { notBefore, expiresAt } = enrollmentWindow(input.now, recovery);
  const token = randomBytes(32).toString("base64url");
  saveEnrollment(db, {
    orgId: input.orgId,
    userId: user.id,
    tokenHash: hashEnrollmentToken(token),
    now: input.now,
    expiresAt,
    notBefore,
  });
  return {
    url: new URL(`/enroll/${token}`, input.publicUrl).href,
    expiresAt,
    activeFrom: notBefore,
  };
}

/** The relying party whose passkeys count as already enrolled; null when any passkey counts. */
function countedRpId(input: { publicUrl: URL; anyPasskeyIsRecovery?: boolean }): string | null {
  if (input.anyPasskeyIsRecovery === true) return null;
  return relyingPartyFor(input.publicUrl).id;
}

/** A recovery link opens after RECOVERY_DELAY_MS and stays open RECOVERY_WINDOW_MS; any other opens now. */
function enrollmentWindow(
  now: Date,
  recovery: boolean,
): { notBefore: Date | null; expiresAt: Date } {
  if (recovery) {
    const notBefore = new Date(now.getTime() + RECOVERY_DELAY_MS);
    return { notBefore, expiresAt: new Date(notBefore.getTime() + RECOVERY_WINDOW_MS) };
  }
  return { notBefore: null, expiresAt: new Date(now.getTime() + ENROLLMENT_TTL_MS) };
}

/**
 * The unused, unexpired enrollment a link token names; null otherwise. A
 * recovery link that doesn't work yet is returned with `waitingUntil` set:
 * the page says when it will, and registering refuses until then.
 */
export function findEnrollment(db: HeelDb, token: string, now: Date): OpenEnrollment | null {
  return findOpenEnrollment(db, hashEnrollmentToken(token), now);
}
