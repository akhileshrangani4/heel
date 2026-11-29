import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  type PublicKeyCredentialRequestOptionsJSON,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { HeelDb } from "../store/db.ts";
import { passkeys, users } from "../store/schema/org.ts";
import {
  type ChallengeBinding,
  type ChallengeRow,
  claimChallenge,
  issueChallenge,
} from "./challenges.ts";

/** The WebAuthn relying party: the human plane's public origin. */
export interface RelyingParty {
  id: string;
  origin: string;
  name: string;
}

/** Pure: the relying party for a `public_url`. Its host is the RP ID. */
export function relyingPartyFor(publicUrl: URL): RelyingParty {
  return { id: publicUrl.hostname, origin: publicUrl.origin, name: "heel" };
}

/** True once anyone in the org has a passkey; the sign-in page says how to enroll otherwise. */
export function anyPasskeyEnrolled(db: HeelDb, orgId: string): boolean {
  return (
    db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.orgId, orgId)).get() !==
    undefined
  );
}

export const base64url = z.string().regex(/^[A-Za-z0-9_-]*$/, "expected base64url");

/** The browser's assertion, as `PublicKeyCredential.toJSON()` (or our page script) sends it. */
const AuthenticationResponseSchema = z.object({
  id: base64url,
  rawId: base64url,
  type: z.literal("public-key"),
  response: z.object({
    clientDataJSON: base64url,
    authenticatorData: base64url,
    signature: base64url,
    userHandle: base64url.exactOptional(),
  }),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).exactOptional(),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
});

export type PasskeyRefusal =
  | "unknown_challenge"
  | "challenge_used"
  | "challenge_expired"
  | "malformed_response"
  | "unknown_passkey"
  | "user_disabled"
  | "invalid_assertion"
  | "no_passkey"
  | "enrollment_invalid"
  | "enrollment_waiting"
  | "already_enrolled";

export type OptionsResult<T> =
  | { ok: true; challengeId: string; options: T }
  | { ok: false; reason: PasskeyRefusal };

/**
 * Who must answer an assertion. Sign-in names nobody (the passkey names the
 * person); a decision or a resume always names the signed-in person, so no
 * other passkey in the org can answer it.
 */
export type AssertionSubject =
  | { purpose: "sign_in"; userId: null }
  | {
      purpose:
        | "decide"
        | "resume"
        | "connect"
        | "mode"
        | "grant"
        | "add_device"
        | "rules"
        | "connection"
        | "manage"
        | "account"
        | "people";
      userId: string;
    };

export type AssertionRequest = AssertionSubject & {
  orgId: string;
  binding: ChallengeBinding;
  now: Date;
};

/** A person's passkeys: the ones an assertion may use, and the ones enrolling must not repeat. */
export function userPasskeys(db: HeelDb, orgId: string, userId: string) {
  return db
    .select({ id: passkeys.id, transports: passkeys.transports })
    .from(passkeys)
    .where(and(eq(passkeys.orgId, orgId), eq(passkeys.userId, userId)))
    .all();
}

/**
 * WebAuthn assertions for the human plane: signing in, and confirming with a
 * passkey. Every decision needs a fresh assertion with user verification whose
 * challenge is bound to what is being decided (I-56); see `deriveChallenge`.
 * Adding a passkey is in passkey-registration.ts.
 */
export class Passkeys {
  readonly #db: HeelDb;
  readonly #rp: RelyingParty;

  constructor(db: HeelDb, rp: RelyingParty) {
    this.#db = db;
    this.#rp = rp;
  }

  get relyingParty(): RelyingParty {
    return this.#rp;
  }

  /** Issues a bound challenge and the options the page passes to `navigator.credentials.get`. */
  async assertionOptions(
    request: AssertionRequest,
  ): Promise<OptionsResult<PublicKeyCredentialRequestOptionsJSON>> {
    const allow =
      request.userId === null ? [] : userPasskeys(this.#db, request.orgId, request.userId);
    if (request.userId !== null && allow.length === 0) return { ok: false, reason: "no_passkey" };
    const issued = issueChallenge(this.#db, request);
    return {
      ok: true,
      challengeId: issued.id,
      options: await this.#requestOptions(issued.bytes, allow),
    };
  }

  /** Options for an open sign-in challenge the page was rendered with (see `openChallenge`). */
  async signInOptions(
    row: ChallengeRow,
  ): Promise<OptionsResult<PublicKeyCredentialRequestOptionsJSON>> {
    // Name this heel's own passkeys. Every heel on one machine shares the RP
    // ID `localhost`, so with none named the browser also offers passkeys made
    // for another heel, which this one would refuse. Their ids aren't secret:
    // heel accepts no other passkeys anyway.
    const own = this.#db
      .select({ id: passkeys.id, transports: passkeys.transports })
      .from(passkeys)
      .where(eq(passkeys.orgId, row.orgId))
      .all();
    return {
      ok: true,
      challengeId: row.id,
      options: await this.#requestOptions(Buffer.from(row.challenge, "base64url"), own),
    };
  }

  async #requestOptions(
    challenge: Buffer,
    allow: readonly { id: string; transports: string[] }[],
  ): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const options = await generateAuthenticationOptions({
      rpID: this.#rp.id,
      challenge: new Uint8Array(challenge),
      userVerification: "required",
      timeout: 120_000,
      ...(allow.length === 0
        ? {}
        : { allowCredentials: allow.map((p) => ({ id: p.id, transports: p.transports })) }),
    });
    if (options.challenge !== challenge.toString("base64url")) {
      throw new Error("WebAuthn options do not carry the issued challenge");
    }
    return options;
  }

  /**
   * Checks an assertion against its challenge. The challenge is burned first
   * (one attempt each), then the passkey must belong to the person it was
   * issued to, the signature must verify for this origin and RP ID, and the
   * authenticator must report user verification.
   */
  async verifyAssertion(
    input: AssertionSubject & {
      orgId: string;
      challengeId: string;
      response: unknown;
      now: Date;
    },
  ): Promise<
    | { ok: true; userId: string; passkeyId: string; binding: ChallengeBinding }
    | { ok: false; reason: PasskeyRefusal; detail?: string }
  > {
    const claimed = claimChallenge(this.#db, {
      orgId: input.orgId,
      id: input.challengeId,
      purpose: input.purpose,
      userId: input.userId,
      now: input.now,
    });
    if (!claimed.ok) return claimed;
    const parsed = AuthenticationResponseSchema.safeParse(input.response);
    if (!parsed.success) return { ok: false, reason: "malformed_response" };
    const response: AuthenticationResponseJSON = parsed.data;

    const passkey = this.#db
      .select({
        id: passkeys.id,
        userId: passkeys.userId,
        publicKey: passkeys.publicKey,
        counter: passkeys.counter,
        transports: passkeys.transports,
        disabledAt: users.disabledAt,
      })
      .from(passkeys)
      .innerJoin(users, eq(users.id, passkeys.userId))
      .where(and(eq(passkeys.orgId, input.orgId), eq(passkeys.id, response.id)))
      .get();
    if (passkey === undefined) return { ok: false, reason: "unknown_passkey" };
    // A decision challenge names its person: another person's passkey can't answer it.
    if (claimed.row.userId !== null && passkey.userId !== claimed.row.userId) {
      return { ok: false, reason: "unknown_passkey" };
    }
    if (passkey.disabledAt !== null) return { ok: false, reason: "user_disabled" };

    let verified: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
    try {
      verified = await verifyAuthenticationResponse({
        response,
        expectedChallenge: claimed.row.challenge,
        expectedOrigin: this.#rp.origin,
        expectedRPID: this.#rp.id,
        credential: {
          id: passkey.id,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: passkey.counter,
          transports: passkey.transports,
        },
        requireUserVerification: true,
      });
    } catch (error) {
      return {
        ok: false,
        reason: "invalid_assertion",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    if (!verified.verified || !verified.authenticationInfo.userVerified) {
      return { ok: false, reason: "invalid_assertion" };
    }
    // Compare-and-set on the counter: of two assertions verified against the
    // same stored counter (a cloned authenticator), only one is accepted.
    const updated = this.#db
      .update(passkeys)
      .set({ counter: verified.authenticationInfo.newCounter, lastUsedAt: input.now })
      .where(and(eq(passkeys.id, passkey.id), eq(passkeys.counter, passkey.counter)))
      .run();
    if (updated.changes !== 1) return { ok: false, reason: "invalid_assertion" };
    return {
      ok: true,
      userId: passkey.userId,
      passkeyId: passkey.id,
      binding: claimed.row.binding,
    };
  }
}
