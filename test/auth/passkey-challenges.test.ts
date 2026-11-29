import { describe, expect, it } from "vitest";
import { CHALLENGE_TTL_MS, deriveChallenge } from "../../src/web/challenges.ts";
import { Passkeys, relyingPartyFor } from "../../src/web/passkeys.ts";
import { testStore } from "../helpers/store.ts";
import { at, DECISION, enroll, ORIGIN, PUBLIC_URL, T0 } from "./passkey-setup.ts";

describe("passkey assertions", () => {
  it("I-56: a decision challenge commits to its binding: changing the call hash changes the bytes", () => {
    const nonce = new Uint8Array(32);
    const base = deriveChallenge(nonce, "decide", DECISION);
    expect(deriveChallenge(nonce, "decide", { ...DECISION })).toEqual(base);
    expect(deriveChallenge(nonce, "decide", { ...DECISION, callHash: "b".repeat(64) })).not.toEqual(
      base,
    );
    expect(deriveChallenge(nonce, "decide", { ...DECISION, intent: "deny" })).not.toEqual(base);
    expect(deriveChallenge(nonce, "resume", DECISION)).not.toEqual(base);
  });

  it("I-56: a fresh, user-verified assertion returns the binding the challenge was issued for", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: t.ownerId,
      purpose: "decide",
      binding: DECISION,
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);
    expect(options.options.userVerification).toBe("required");
    expect(options.options.allowCredentials?.map((c) => c.id)).toEqual([authenticator.id]);

    const verified = await pk.verifyAssertion({
      orgId: t.orgId,
      challengeId: options.challengeId,
      purpose: "decide",
      userId: t.ownerId,
      response: authenticator.assert(options.options, ORIGIN),
      now: T0,
    });
    expect(verified).toEqual({
      ok: true,
      userId: t.ownerId,
      passkeyId: authenticator.id,
      binding: DECISION,
    });
  });

  it("I-56: an assertion signed for one decision can't answer another decision's challenge", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const issue = (binding: Record<string, string>) =>
      pk.assertionOptions({
        orgId: t.orgId,
        userId: t.ownerId,
        purpose: "decide",
        binding,
        now: T0,
      });
    const approveA = await issue(DECISION);
    const approveB = await issue({ ...DECISION, approvalId: "apr_2", callHash: "b".repeat(64) });
    if (!approveA.ok || !approveB.ok) throw new Error("options refused");

    // Signed over A's challenge, presented as the answer to B.
    const result = await pk.verifyAssertion({
      orgId: t.orgId,
      challengeId: approveB.challengeId,
      purpose: "decide",
      userId: t.ownerId,
      response: authenticator.assert(approveA.options, ORIGIN),
      now: T0,
    });
    expect(result).toMatchObject({ ok: false, code: "invalid_assertion" });
  });

  it("I-56: each challenge answers once; a replayed assertion is refused", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: t.ownerId,
      purpose: "decide",
      binding: DECISION,
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);
    const response = authenticator.assert(options.options, ORIGIN);
    const input = {
      orgId: t.orgId,
      challengeId: options.challengeId,
      purpose: "decide" as const,
      userId: t.ownerId,
      response,
      now: T0,
    };
    expect(await pk.verifyAssertion(input)).toMatchObject({ ok: true });
    expect(await pk.verifyAssertion(input)).toEqual({
      ok: false,
      code: "challenge_used",
      message: "the challenge was already used",
    });
  });

  it("I-56: a failed attempt burns the challenge, so it can't be retried", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: t.ownerId,
      purpose: "decide",
      binding: DECISION,
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);
    const base = {
      orgId: t.orgId,
      challengeId: options.challengeId,
      purpose: "decide" as const,
      userId: t.ownerId,
      now: T0,
    };
    expect(await pk.verifyAssertion({ ...base, response: { not: "an assertion" } })).toEqual({
      ok: false,
      code: "malformed_response",
      message: "the answer isn't an assertion",
    });
    expect(
      await pk.verifyAssertion({
        ...base,
        response: authenticator.assert(options.options, ORIGIN),
      }),
    ).toEqual({ ok: false, code: "challenge_used", message: "the challenge was already used" });
  });

  it("I-56: a challenge expires after five minutes", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: t.ownerId,
      purpose: "decide",
      binding: DECISION,
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);
    const result = await pk.verifyAssertion({
      orgId: t.orgId,
      challengeId: options.challengeId,
      purpose: "decide",
      userId: t.ownerId,
      response: authenticator.assert(options.options, ORIGIN),
      now: at(CHALLENGE_TTL_MS),
    });
    expect(result).toEqual({
      ok: false,
      code: "challenge_expired",
      message: "the challenge expired",
    });
  });

  it("a challenge for one purpose can't be claimed as another", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: t.ownerId,
      purpose: "resume",
      binding: { scope: "global", target: "" },
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);
    expect(
      await pk.verifyAssertion({
        orgId: t.orgId,
        challengeId: options.challengeId,
        purpose: "decide",
        userId: t.ownerId,
        response: authenticator.assert(options.options, ORIGIN),
        now: T0,
      }),
    ).toEqual({
      ok: false,
      code: "unknown_challenge",
      message: "heel issued no such challenge for this",
    });
  });
});
