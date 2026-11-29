import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  type PublicKeyCredentialRequestOptionsJSON,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { z } from "zod";
import { type ChallengeRefusal, type ChallengeRow, claimChallenge } from "../store/challenges.ts";
import type { HeelDb } from "../store/db.ts";
import {
  findPasskey,
  orgPasskeys,
  type PasskeyDescriptor,
  recordPasskeyUse,
  userPasskeys,
} from "../store/passkeys.ts";
import type { Failure } from "../util/result.ts";
import { type ChallengeBinding, issueChallenge } from "./challenges.ts";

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
  | Failure<PasskeyRefusal>;

/** The message for a refusal the store's `claimChallenge` returns. */
export const CHALLENGE_REFUSALS: Record<ChallengeRefusal, string> = {
  unknown_challenge: "heel issued no such challenge for this",
  challenge_used: "the challenge was already used",
  challenge_expired: "the challenge expired",
};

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
    const allow = namedPasskeys(this.#db, request);
    if (request.userId !== null && allow.length === 0) {
      return { ok: false, code: "no_passkey", message: "this person has no passkey" };
    }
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
    const own = orgPasskeys(this.#db, row.orgId);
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
      ...(allow.length !== 0 && {
        allowCredentials: allow.map((p) => ({ id: p.id, transports: p.transports })),
      }),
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
    | Failure<PasskeyRefusal>
  > {
    const claimed = claimChallenge(this.#db, {
      orgId: input.orgId,
      id: input.challengeId,
      purpose: input.purpose,
      userId: input.userId,
      now: input.now,
    });
    if (!claimed.ok) {
      return { ok: false, code: claimed.reason, message: CHALLENGE_REFUSALS[claimed.reason] };
    }
    const parsed = AuthenticationResponseSchema.safeParse(input.response);
    if (!parsed.success) {
      return { ok: false, code: "malformed_response", message: "the answer isn't an assertion" };
    }
    const response: AuthenticationResponseJSON = parsed.data;

    const passkey = findPasskey(this.#db, input.orgId, response.id);
    if (passkey === null) {
      return { ok: false, code: "unknown_passkey", message: "heel has no such passkey" };
    }
    // A decision challenge names its person: another person's passkey can't answer it.
    if (claimed.row.userId !== null && passkey.userId !== claimed.row.userId) {
      return { ok: false, code: "unknown_passkey", message: "the passkey is someone else's" };
    }
    if (passkey.disabledAt !== null) {
      return { ok: false, code: "user_disabled", message: "the passkey's person is disabled" };
    }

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
        code: "invalid_assertion",
        message: `the assertion didn't verify: ${errorText(error)}`,
      };
    }
    if (!verified.verified || !verified.authenticationInfo.userVerified) {
      return {
        ok: false,
        code: "invalid_assertion",
        message: "the assertion didn't verify with user verification",
      };
    }
    const recorded = recordPasskeyUse(this.#db, {
      orgId: input.orgId,
      id: passkey.id,
      verifiedCounter: passkey.counter,
      newCounter: verified.authenticationInfo.newCounter,
      now: input.now,
    });
    if (!recorded) {
      return {
        ok: false,
        code: "invalid_assertion",
        message: "another assertion used the passkey's counter first",
      };
    }
    return {
      ok: true,
      userId: passkey.userId,
      passkeyId: passkey.id,
      binding: claimed.row.binding,
    };
  }
}

/** The passkeys a challenge names: the person's own, or none for an open sign-in. */
function namedPasskeys(db: HeelDb, request: AssertionRequest): PasskeyDescriptor[] {
  if (request.userId === null) return [];
  return userPasskeys(db, request.orgId, request.userId);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
