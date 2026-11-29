import {
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { HeelDb } from "../store/db.ts";
import { enrollments, passkeys } from "../store/schema/org.ts";
import { claimChallenge, issueChallenge } from "./challenges.ts";
import { findEnrollment } from "./enrollments.ts";
import {
  base64url,
  type OptionsResult,
  type PasskeyRefusal,
  type RelyingParty,
  userPasskeys,
} from "./passkeys.ts";

const transports = z.array(z.string()).exactOptional();

const RegistrationResponseSchema = z.object({
  id: base64url,
  rawId: base64url,
  type: z.literal("public-key"),
  response: z.object({
    clientDataJSON: base64url,
    attestationObject: base64url,
    transports,
  }),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).exactOptional(),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
});

/** Options for `navigator.credentials.create` on the enrollment page. */
export async function registrationOptions(
  db: HeelDb,
  rp: RelyingParty,
  input: { token: string; now: Date },
): Promise<OptionsResult<PublicKeyCredentialCreationOptionsJSON>> {
  const enrollment = findEnrollment(db, input.token, input.now);
  if (enrollment === null) return { ok: false, reason: "enrollment_invalid" };
  if (enrollment.waitingUntil !== null) return { ok: false, reason: "enrollment_waiting" };
  const issued = issueChallenge(db, {
    orgId: enrollment.orgId,
    userId: enrollment.userId,
    purpose: "enroll",
    binding: { enrollmentId: enrollment.id },
    now: input.now,
  });
  const options = await generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: enrollment.userName,
    userID: new TextEncoder().encode(enrollment.userId),
    challenge: new Uint8Array(issued.bytes),
    attestationType: "none",
    timeout: 120_000,
    excludeCredentials: userPasskeys(db, enrollment.orgId, enrollment.userId).map((p) => ({
      id: p.id,
      transports: p.transports,
    })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return { ok: true, challengeId: issued.id, options };
}

/** Verifies the new credential, stores it and uses up the enrollment link. */
export async function finishRegistration(
  db: HeelDb,
  rp: RelyingParty,
  input: {
    token: string;
    challengeId: string;
    response: unknown;
    now: Date;
  },
): Promise<
  | { ok: true; userId: string; passkeyId: string }
  | { ok: false; reason: PasskeyRefusal; detail?: string }
> {
  const enrollment = findEnrollment(db, input.token, input.now);
  if (enrollment === null) return { ok: false, reason: "enrollment_invalid" };
  if (enrollment.waitingUntil !== null) return { ok: false, reason: "enrollment_waiting" };
  const claimed = claimChallenge(db, {
    orgId: enrollment.orgId,
    id: input.challengeId,
    purpose: "enroll",
    userId: enrollment.userId,
    now: input.now,
  });
  if (!claimed.ok) return claimed;
  if (claimed.row.binding["enrollmentId"] !== enrollment.id) {
    return { ok: false, reason: "unknown_challenge" };
  }
  const parsed = RegistrationResponseSchema.safeParse(input.response);
  if (!parsed.success) return { ok: false, reason: "malformed_response" };
  const response: RegistrationResponseJSON = parsed.data;

  let verified: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verified = await verifyRegistrationResponse({
      response,
      expectedChallenge: claimed.row.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
    });
  } catch (error) {
    return {
      ok: false,
      reason: "invalid_assertion",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  if (!verified.verified || !verified.registrationInfo.userVerified) {
    return { ok: false, reason: "invalid_assertion" };
  }
  const credential = verified.registrationInfo.credential;
  return db.transaction(
    (
      tx,
    ): { ok: true; userId: string; passkeyId: string } | { ok: false; reason: PasskeyRefusal } => {
      // Checked before the link is used up, so a duplicate leaves the link usable.
      const existing = tx
        .select({ id: passkeys.id })
        .from(passkeys)
        .where(eq(passkeys.id, credential.id))
        .get();
      if (existing !== undefined) return { ok: false, reason: "already_enrolled" };
      const used = tx
        .update(enrollments)
        .set({ usedAt: input.now })
        .where(and(eq(enrollments.id, enrollment.id), isNull(enrollments.usedAt)))
        .run();
      if (used.changes !== 1) return { ok: false, reason: "enrollment_invalid" };
      tx.insert(passkeys)
        .values({
          id: credential.id,
          orgId: enrollment.orgId,
          userId: enrollment.userId,
          publicKey: Buffer.from(credential.publicKey),
          counter: credential.counter,
          transports: credential.transports ?? [],
          rpId: rp.id,
          createdAt: input.now,
        })
        .run();
      return { ok: true, userId: enrollment.userId, passkeyId: credential.id };
    },
    { behavior: "immediate" },
  );
}
