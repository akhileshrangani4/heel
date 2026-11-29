import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { passkeys, users } from "../../src/store/schema/org.ts";
import { webauthnChallenges } from "../../src/store/schema/sign-in.ts";
import { Passkeys, relyingPartyFor } from "../../src/web/passkeys.ts";
import { attribute, humanPlaneHarness } from "../helpers/human-plane.ts";
import { testStore } from "../helpers/store.ts";
import { addUser, DECISION, enroll, ORIGIN, PUBLIC_URL, T0 } from "./passkey-setup.ts";

describe("passkey assertions", () => {
  it("I-56: refuses an assertion without user verification", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: t.ownerId,
      purpose: "resume",
      binding: { scope: "agent", target: "inbox-bot" },
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);
    const result = await pk.verifyAssertion({
      orgId: t.orgId,
      challengeId: options.challengeId,
      purpose: "resume",
      userId: t.ownerId,
      response: authenticator.assert(options.options, ORIGIN, { userVerified: false }),
      now: T0,
    });
    expect(result).toMatchObject({ ok: false, code: "invalid_assertion" });
  });

  it("I-56: refuses an assertion made for another origin", async () => {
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
      response: authenticator.assert(options.options, "https://heel.example.com.evil.test"),
      now: T0,
    });
    expect(result).toMatchObject({ ok: false, code: "invalid_assertion" });
  });

  it("I-56: another person's passkey can't answer a challenge issued to the approver", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    await enroll(t, pk);
    const malloryId = addUser(t, "mallory");
    const mallory = await enroll(t, pk, "mallory");
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: t.ownerId,
      purpose: "decide",
      binding: DECISION,
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);

    // Mallory's session can't claim the owner's challenge at all…
    expect(
      await pk.verifyAssertion({
        orgId: t.orgId,
        challengeId: options.challengeId,
        purpose: "decide",
        userId: malloryId,
        response: mallory.assert(options.options, ORIGIN),
        now: T0,
      }),
    ).toEqual({
      ok: false,
      code: "unknown_challenge",
      message: "heel issued no such challenge for this",
    });
    // …and the owner's session can't answer it with Mallory's passkey.
    const again = await pk.assertionOptions({
      orgId: t.orgId,
      userId: t.ownerId,
      purpose: "decide",
      binding: DECISION,
      now: T0,
    });
    if (!again.ok) throw new Error(again.code);
    expect(
      await pk.verifyAssertion({
        orgId: t.orgId,
        challengeId: again.challengeId,
        purpose: "decide",
        userId: t.ownerId,
        response: mallory.assert(again.options, ORIGIN),
        now: T0,
      }),
    ).toEqual({ ok: false, code: "unknown_passkey", message: "the passkey is someone else's" });
  });

  it("refuses decision options for a person with no passkey", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    expect(
      await pk.assertionOptions({
        orgId: t.orgId,
        userId: t.ownerId,
        purpose: "decide",
        binding: DECISION,
        now: T0,
      }),
    ).toEqual({ ok: false, code: "no_passkey", message: "this person has no passkey" });
    expect(t.db.select().from(webauthnChallenges).all()).toEqual([]);
  });

  it("sign-in accepts any enrolled passkey and names its person", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: null,
      purpose: "sign_in",
      binding: {},
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);
    expect(options.options.allowCredentials).toBeUndefined();
    expect(
      await pk.verifyAssertion({
        orgId: t.orgId,
        challengeId: options.challengeId,
        purpose: "sign_in",
        userId: null,
        response: authenticator.assert(options.options, ORIGIN),
        now: T0,
      }),
    ).toMatchObject({ ok: true, userId: t.ownerId });
  });

  it("a disabled person's passkey stops working", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const authenticator = await enroll(t, pk);
    t.db.update(users).set({ disabledAt: T0 }).where(eq(users.id, t.ownerId)).run();
    const options = await pk.assertionOptions({
      orgId: t.orgId,
      userId: null,
      purpose: "sign_in",
      binding: {},
      now: T0,
    });
    if (!options.ok) throw new Error(options.code);
    expect(
      await pk.verifyAssertion({
        orgId: t.orgId,
        challengeId: options.challengeId,
        purpose: "sign_in",
        userId: null,
        response: authenticator.assert(options.options, ORIGIN),
        now: T0,
      }),
    ).toEqual({ ok: false, code: "user_disabled", message: "the passkey's person is disabled" });
  });
});

describe("passkey sign-in options", () => {
  it("name this heel's own passkeys, so the browser doesn't offer another heel's", async () => {
    const h = humanPlaneHarness();
    await h.enroll();
    const page = await (await h.fetch("/sign-in")).text();
    const challengeId = attribute(page, "data-challenge-id");
    const response = await h.fetch("/sign-in/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId }),
    });
    const { options } = (await response.json()) as {
      options: { allowCredentials?: { id: string }[] };
    };
    const ids = h.t.db
      .select({ id: passkeys.id })
      .from(passkeys)
      .all()
      .map((p) => p.id);
    expect(ids).toHaveLength(1);
    expect(options.allowCredentials?.map((c) => c.id)).toEqual(ids);
  });
});
