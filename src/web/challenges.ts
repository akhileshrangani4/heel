import { createHash, randomBytes } from "node:crypto";
import { canonicalJson } from "../core/canonical.ts";
import { type ChallengePurpose, saveChallenge } from "../store/challenges.ts";
import type { HeelDb } from "../store/db.ts";

/** How long a person has to answer the passkey prompt. */
export const CHALLENGE_TTL_MS = 5 * 60_000;

/** What an assertion authorizes, e.g. `{ intent, approvalId, callHash }`. Values are plain strings. */
export type ChallengeBinding = Readonly<Record<string, string>>;

/**
 * Pure: the challenge bytes an authenticator signs. They are a hash over a
 * fresh nonce and the canonical purpose and binding, so a signed assertion
 * commits to exactly the decision the person confirmed (I-56): an assertion
 * for one approval, call hash or intent can't be replayed for another.
 */
export function deriveChallenge(
  nonce: Uint8Array,
  purpose: ChallengePurpose,
  binding: ChallengeBinding,
): Buffer {
  const canonical = canonicalJson({ purpose, binding });
  if (!canonical.ok) throw new TypeError(canonical.message);
  return createHash("sha256").update(nonce).update(canonical.json).digest();
}

export interface IssueChallengeInput {
  orgId: string;
  /** Who must answer; null for sign-in, where the passkey names the person. */
  userId: string | null;
  purpose: ChallengePurpose;
  binding: ChallengeBinding;
  now: Date;
}

export interface IssuedChallenge {
  id: string;
  /** The raw challenge bytes, for the WebAuthn options. */
  bytes: Buffer;
  expiresAt: Date;
}

/** Derives and stores a one-time challenge bound to `binding`. */
export function issueChallenge(db: HeelDb, input: IssueChallengeInput): IssuedChallenge {
  const bytes = deriveChallenge(randomBytes(32), input.purpose, input.binding);
  const expiresAt = new Date(input.now.getTime() + CHALLENGE_TTL_MS);
  const id = saveChallenge(db, {
    orgId: input.orgId,
    userId: input.userId,
    purpose: input.purpose,
    challenge: bytes.toString("base64url"),
    binding: input.binding,
    now: input.now,
    expiresAt,
  });
  return { id, bytes, expiresAt };
}
