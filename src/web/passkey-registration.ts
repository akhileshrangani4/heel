import {
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { z } from "zod";
import { claimChallenge } from "../store/challenges.ts";
import type { HeelDb } from "../store/db.ts";
import { type EnrollPasskeyResult, enrollPasskey, userPasskeys } from "../store/passkeys.ts";
import type { Failure } from "../util/result.ts";
import { issueChallenge } from "./challenges.ts";
import { findEnrollment } from "./enrollments.ts";
import {
  base64url,
  CHALLENGE_REFUSALS,
  type OptionsResult,
  type PasskeyRefusal,
  type RelyingParty,
} from "./passkeys.ts";

/** The message for a refusal the store's `enrollPasskey` returns. */
const ENROLL_REFUSALS: Record<Extract<EnrollPasskeyResult, { ok: false }>["reason"], string> = {
  already_enrolled: "the passkey is already enrolled",
  enrollment_invalid: "the enrollment link is unknown, used or expired",
};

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
  if (enrollment === null) {
    return {
      ok: false,
      code: "enrollment_invalid",
      message: "the enrollment link is unknown, used or expired",
    };
  }
  if (enrollment.waitingUntil !== null) {
    return { ok: false, code: "enrollment_waiting", message: "the recovery link doesn't work yet" };
  }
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
): Promise<{ ok: true; userId: string; passkeyId: string } | Failure<PasskeyRefusal>> {
  const enrollment = findEnrollment(db, input.token, input.now);
  if (enrollment === null) {
    return {
      ok: false,
      code: "enrollment_invalid",
      message: "the enrollment link is unknown, used or expired",
    };
  }
  if (enrollment.waitingUntil !== null) {
    return { ok: false, code: "enrollment_waiting", message: "the recovery link doesn't work yet" };
  }
  const claimed = claimChallenge(db, {
    orgId: enrollment.orgId,
    id: input.challengeId,
    purpose: "enroll",
    userId: enrollment.userId,
    now: input.now,
  });
  if (!claimed.ok) {
    return { ok: false, code: claimed.reason, message: CHALLENGE_REFUSALS[claimed.reason] };
  }
  if (claimed.row.binding["enrollmentId"] !== enrollment.id) {
    return { ok: false, code: "unknown_challenge", message: "the challenge is for another link" };
  }
  const parsed = RegistrationResponseSchema.safeParse(input.response);
  if (!parsed.success) {
    return { ok: false, code: "malformed_response", message: "the answer isn't a registration" };
  }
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
      code: "invalid_assertion",
      message: `the registration didn't verify: ${errorText(error)}`,
    };
  }
  if (!verified.verified || !verified.registrationInfo.userVerified) {
    return {
      ok: false,
      code: "invalid_assertion",
      message: "the registration didn't verify with user verification",
    };
  }
  const credential = verified.registrationInfo.credential;
  const enrolled = enrollPasskey(db, {
    enrollmentId: enrollment.id,
    orgId: enrollment.orgId,
    userId: enrollment.userId,
    id: credential.id,
    publicKey: credential.publicKey,
    counter: credential.counter,
    transports: credential.transports ?? [],
    rpId: rp.id,
    now: input.now,
  });
  if (!enrolled.ok) {
    return { ok: false, code: enrolled.reason, message: ENROLL_REFUSALS[enrolled.reason] };
  }
  return { ok: true, userId: enrollment.userId, passkeyId: credential.id };
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
