import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelEnrollment, pendingRecoveries } from "../../src/store/enrollments.ts";
import { passkeys, users } from "../../src/store/schema/org.ts";
import {
  createEnrollment,
  ENROLLMENT_TTL_MS,
  findEnrollment,
  RECOVERY_DELAY_MS,
} from "../../src/web/enrollments.ts";
import { finishRegistration, registrationOptions } from "../../src/web/passkey-registration.ts";
import { Passkeys, relyingPartyFor } from "../../src/web/passkeys.ts";
import { SoftAuthenticator } from "../helpers/authenticator.ts";
import { testStore } from "../helpers/store.ts";
import { addUser, at, enroll, ORIGIN, PUBLIC_URL, T0, tokenOf } from "./passkey-setup.ts";

describe("passkey enrollment (Q-N2)", () => {
  it("I-58: a one-time admin-socket link enrolls a passkey, and the link can't be reused", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const link = createEnrollment(t.db, {
      orgId: t.orgId,
      userName: "owner",
      publicUrl: PUBLIC_URL,
      now: T0,
    });
    if (!link.ok) throw new Error(link.message);
    expect(link.url).toMatch(/^https:\/\/heel\.example\.com\/enroll\/[A-Za-z0-9_-]{43}$/);
    expect(link.expiresAt).toEqual(at(ENROLLMENT_TTL_MS));

    const token = tokenOf(link.url);
    const options = await registrationOptions(t.db, pk.relyingParty, { token, now: T0 });
    if (!options.ok) throw new Error(options.code);
    expect(options.options.rp).toEqual({ id: "heel.example.com", name: "heel" });
    expect(options.options.authenticatorSelection).toMatchObject({
      residentKey: "required",
      userVerification: "required",
    });
    const authenticator = new SoftAuthenticator();
    const done = await finishRegistration(t.db, pk.relyingParty, {
      token,
      challengeId: options.challengeId,
      response: authenticator.register(options.options, ORIGIN),
      now: T0,
    });
    expect(done).toEqual({ ok: true, userId: t.ownerId, passkeyId: authenticator.id });

    const stored = t.db.select().from(passkeys).all();
    expect(stored.map((p) => [p.id, p.userId])).toEqual([[authenticator.id, t.ownerId]]);
    // Only the token's hash is stored; the link is spent.
    expect(await registrationOptions(t.db, pk.relyingParty, { token, now: T0 })).toEqual({
      ok: false,
      code: "enrollment_invalid",
      message: "the enrollment link is unknown, used or expired",
    });
  });

  it("refuses an expired enrollment link", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const link = createEnrollment(t.db, {
      orgId: t.orgId,
      userName: "owner",
      publicUrl: PUBLIC_URL,
      now: T0,
    });
    if (!link.ok) throw new Error(link.message);
    expect(
      await registrationOptions(t.db, pk.relyingParty, {
        token: tokenOf(link.url),
        now: at(ENROLLMENT_TTL_MS),
      }),
    ).toEqual({
      ok: false,
      code: "enrollment_invalid",
      message: "the enrollment link is unknown, used or expired",
    });
  });

  it("a new link replaces the user's older one (recovery and new devices)", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const first = createEnrollment(t.db, {
      orgId: t.orgId,
      userName: "owner",
      publicUrl: PUBLIC_URL,
      now: T0,
    });
    if (!first.ok) throw new Error(first.message);
    await enroll(t, pk);
    expect(
      await registrationOptions(t.db, pk.relyingParty, { token: tokenOf(first.url), now: T0 }),
    ).toEqual({
      ok: false,
      code: "enrollment_invalid",
      message: "the enrollment link is unknown, used or expired",
    });
    // A second device, from a link made after confirming with the first passkey.
    await enroll(t, pk, "owner", T0, true);
    expect(t.db.select().from(passkeys).all()).toHaveLength(2);
  });

  it("a command-line link for someone with a passkey is a recovery link: it waits a day", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    await enroll(t, pk);
    const recovery = createEnrollment(t.db, {
      orgId: t.orgId,
      userName: "owner",
      publicUrl: PUBLIC_URL,
      now: T0,
    });
    if (!recovery.ok) throw new Error(recovery.message);
    expect(recovery.activeFrom).toEqual(at(RECOVERY_DELAY_MS));
    expect(pendingRecoveries(t.db, t.orgId, T0)).toMatchObject([{ userName: "owner" }]);
    expect(
      await registrationOptions(t.db, pk.relyingParty, { token: tokenOf(recovery.url), now: T0 }),
    ).toEqual({
      ok: false,
      code: "enrollment_waiting",
      message: "the recovery link doesn't work yet",
    });
    expect(findEnrollment(t.db, tokenOf(recovery.url), T0)?.waitingUntil).toEqual(
      at(RECOVERY_DELAY_MS),
    );
    // After the wait it works, until it's used.
    const later = at(RECOVERY_DELAY_MS + 1);
    expect(
      (
        await registrationOptions(t.db, pk.relyingParty, {
          token: tokenOf(recovery.url),
          now: later,
        })
      ).ok,
    ).toBe(true);
  });

  it("isn't recovery after public_url changes: old passkeys can't sign in at the new address", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    await enroll(t, pk);
    const moved = createEnrollment(t.db, {
      orgId: t.orgId,
      userName: "owner",
      publicUrl: new URL("https://heel.tailnet.example"),
      now: T0,
    });
    if (!moved.ok) throw new Error(moved.message);
    expect(moved.activeFrom).toBeNull();
  });

  it("a cancelled recovery link never works", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    await enroll(t, pk);
    const recovery = createEnrollment(t.db, {
      orgId: t.orgId,
      userName: "owner",
      publicUrl: PUBLIC_URL,
      now: T0,
    });
    if (!recovery.ok) throw new Error(recovery.message);
    const [pending] = pendingRecoveries(t.db, t.orgId, T0);
    expect(cancelEnrollment(t.db, t.orgId, pending?.id ?? "")).toBe(true);
    expect(
      await registrationOptions(t.db, pk.relyingParty, {
        token: tokenOf(recovery.url),
        now: at(RECOVERY_DELAY_MS + 1),
      }),
    ).toEqual({
      ok: false,
      code: "enrollment_invalid",
      message: "the enrollment link is unknown, used or expired",
    });
    expect(pendingRecoveries(t.db, t.orgId, T0)).toEqual([]);
  });

  it("names unknown and disabled users", () => {
    const t = testStore();
    const input = { orgId: t.orgId, publicUrl: PUBLIC_URL, now: T0 };
    expect(createEnrollment(t.db, { ...input, userName: "nobody" })).toEqual({
      ok: false,
      code: "unknown_user",
      message: 'no user named "nobody"',
    });
    const id = addUser(t, "gone");
    t.db.update(users).set({ disabledAt: T0 }).where(eq(users.id, id)).run();
    expect(createEnrollment(t.db, { ...input, userName: "gone" })).toEqual({
      ok: false,
      code: "user_disabled",
      message: 'user "gone" is disabled',
    });
  });

  it("refuses a registration made for another origin", async () => {
    const t = testStore();
    const pk = new Passkeys(t.db, relyingPartyFor(PUBLIC_URL));
    const link = createEnrollment(t.db, {
      orgId: t.orgId,
      userName: "owner",
      publicUrl: PUBLIC_URL,
      now: T0,
    });
    if (!link.ok) throw new Error(link.message);
    const token = tokenOf(link.url);
    const options = await registrationOptions(t.db, pk.relyingParty, { token, now: T0 });
    if (!options.ok) throw new Error(options.code);
    const result = await finishRegistration(t.db, pk.relyingParty, {
      token,
      challengeId: options.challengeId,
      response: new SoftAuthenticator().register(options.options, "https://evil.example.com"),
      now: T0,
    });
    expect(result).toMatchObject({ ok: false, code: "invalid_assertion" });
    expect(t.db.select().from(passkeys).all()).toEqual([]);
  });
});
