import { and, eq, isNull, lt } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb } from "./db.ts";
import { newId } from "./ids.ts";
import { type ChallengePurpose, webauthnChallenges } from "./schema/sign-in.ts";

export type { ChallengePurpose };

export type ChallengeRow = typeof webauthnChallenges.$inferSelect;

export interface NewChallenge {
  orgId: string;
  /** Who must answer; null for sign-in, where the passkey names the person. */
  userId: string | null;
  purpose: ChallengePurpose;
  /** The base64url bytes the authenticator signs. */
  challenge: string;
  binding: Readonly<Record<string, string>>;
  now: Date;
  expiresAt: Date;
}

/**
 * Stores a one-time challenge and returns its id. Expired rows are pruned
 * first, so a sign-in page that anyone can load can't grow the table without
 * bound.
 */
export function saveChallenge(db: HeelDb, input: NewChallenge): string {
  const id = newId("challenge");
  db.transaction((tx) => {
    tx.delete(webauthnChallenges).where(lt(webauthnChallenges.expiresAt, input.now)).run();
    tx.insert(webauthnChallenges)
      .values({
        id,
        orgId: input.orgId,
        userId: input.userId,
        purpose: input.purpose,
        challenge: input.challenge,
        binding: { ...input.binding },
        createdAt: input.now,
        expiresAt: input.expiresAt,
      })
      .run();
  });
  return id;
}

/** A challenge that can still be answered, without claiming it; null otherwise. */
export function openChallenge(
  db: HeelDb,
  orgId: string,
  id: string,
  purpose: ChallengePurpose,
  now: Date,
): ChallengeRow | null {
  const row = db
    .select()
    .from(webauthnChallenges)
    .where(
      and(
        eq(webauthnChallenges.orgId, orgId),
        eq(webauthnChallenges.id, id),
        eq(webauthnChallenges.purpose, purpose),
        isNull(webauthnChallenges.usedAt),
      ),
    )
    .get();
  if (row === undefined || row.expiresAt.getTime() <= now.getTime()) return null;
  return row;
}

export type ChallengeRefusal = "unknown_challenge" | "challenge_used" | "challenge_expired";

export type ClaimResult = { ok: true; row: ChallengeRow } | Failure<ChallengeRefusal>;

export interface ClaimInput {
  orgId: string;
  id: string;
  purpose: ChallengePurpose;
  /**
   * The person answering. A challenge issued to a user can be claimed only
   * by that user; a sign-in challenge (no user) by anyone.
   */
  userId: string | null;
  now: Date;
}

/**
 * Marks a challenge used, exactly once. Every attempt burns it, before the
 * signature is checked, so a failed assertion can't be retried against the
 * same challenge and two concurrent answers can't both succeed.
 */
export function claimChallenge(db: HeelDb, input: ClaimInput): ClaimResult {
  return db.transaction(
    (tx): ClaimResult => {
      const row = tx
        .select()
        .from(webauthnChallenges)
        .where(and(eq(webauthnChallenges.orgId, input.orgId), eq(webauthnChallenges.id, input.id)))
        .get();
      // A challenge for another purpose or person reads as unknown: it isn't this caller's.
      if (
        row === undefined ||
        row.purpose !== input.purpose ||
        (row.userId !== null && row.userId !== input.userId)
      ) {
        const message = "no such challenge for this person and purpose";
        return { ok: false, code: "unknown_challenge", message };
      }
      if (row.usedAt !== null) {
        return { ok: false, code: "challenge_used", message: "the challenge was already answered" };
      }
      const claimed = tx
        .update(webauthnChallenges)
        .set({ usedAt: input.now })
        .where(and(eq(webauthnChallenges.id, row.id), isNull(webauthnChallenges.usedAt)))
        .run();
      if (claimed.changes !== 1) {
        return { ok: false, code: "challenge_used", message: "the challenge was already answered" };
      }
      if (row.expiresAt.getTime() <= input.now.getTime()) {
        return { ok: false, code: "challenge_expired", message: "the challenge has expired" };
      }
      return { ok: true, row: { ...row, usedAt: input.now } };
    },
    { behavior: "immediate" },
  );
}
