import { describe, expect, it } from "vitest";
import { Passkeys, relyingPartyFor } from "../../src/web/passkeys.ts";
import { testStore } from "../helpers/store.ts";
import { enroll, ORIGIN, PUBLIC_URL, T0 } from "./passkey-setup.ts";

const BINDING = { scope: "agent", target: "inbox-bot" } as const;

async function resumeChallenge(pk: Passkeys, orgId: string, userId: string) {
  const options = await pk.assertionOptions({
    orgId,
    userId,
    purpose: "resume",
    binding: BINDING,
    now: T0,
  });
  if (!options.ok) throw new Error(options.reason);
  return options;
}

describe("passkey signature counter", () => {
  it("I-56: refuses an assertion whose counter is behind the stored one, as a cloned passkey's would be", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const first = await resumeChallenge(pk, t.orgId, t.ownerId);
    const second = await resumeChallenge(pk, t.orgId, t.ownerId);
    const behind = authenticator.assert(first.options, ORIGIN);
    const ahead = authenticator.assert(second.options, ORIGIN);

    const accepted = await pk.verifyAssertion({
      orgId: t.orgId,
      challengeId: second.challengeId,
      purpose: "resume",
      userId: t.ownerId,
      response: ahead,
      now: T0,
    });
    expect(accepted).toMatchObject({ ok: true });

    const refused = await pk.verifyAssertion({
      orgId: t.orgId,
      challengeId: first.challengeId,
      purpose: "resume",
      userId: t.ownerId,
      response: behind,
      now: T0,
    });
    expect(refused).toMatchObject({ ok: false, reason: "invalid_assertion" });
  });

  it("I-56: of two assertions checked against the same stored counter, only one is accepted", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const first = await resumeChallenge(pk, t.orgId, t.ownerId);
    const second = await resumeChallenge(pk, t.orgId, t.ownerId);
    const attempts = [first, second].map((challenge) => ({
      challengeId: challenge.challengeId,
      response: authenticator.assert(challenge.options, ORIGIN),
    }));

    // Both start before either finishes, so both are checked against the
    // counter stored at enrollment. Only the first to record its new counter wins.
    const results = await Promise.all(
      attempts.map(({ challengeId, response }) =>
        pk.verifyAssertion({
          orgId: t.orgId,
          challengeId,
          purpose: "resume",
          userId: t.ownerId,
          response,
          now: T0,
        }),
      ),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      expect.objectContaining({ ok: false, reason: "invalid_assertion" }),
    ]);
  });
});
