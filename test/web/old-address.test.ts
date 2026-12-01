import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import { passkeys } from "../../src/store/schema/org.ts";
import type { SoftAuthenticator } from "../helpers/authenticator.ts";
import { humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";

/**
 * After heel moves to a new address (`heel init --new-address`, or a new
 * public_url), a passkey made for the old host can never sign there. heel
 * treats it as retired: never offered or accepted, not counted, and listed
 * on Settings, Devices as from an old address with a way to remove it.
 */

type Harness = ReturnType<typeof humanPlaneHarness>;

/** Marks a passkey as made for another host, as an address move leaves it. */
function retire(h: Harness, key: SoftAuthenticator): void {
  h.t.db.update(passkeys).set({ rpId: "localhost" }).where(eq(passkeys.id, key.id)).run();
}

/** What `heel status` reads: the admin socket's ping. */
function ping(h: Harness) {
  const handle = createAdminHandler({
    db: h.t.db,
    orgId: h.t.orgId,
    vault: null,
    version: "test",
    publicUrl: PUBLIC_URL,
  });
  return handle({ method: "ping" });
}

function passkeyIds(h: Harness): string[] {
  return h.t.db
    .select({ id: passkeys.id })
    .from(passkeys)
    .all()
    .map((p) => p.id);
}

describe("passkeys from an old address", () => {
  it("I-56: a passkey made for an old address can't sign in or confirm anything", async () => {
    const h = humanPlaneHarness();
    const old = await h.enroll();
    const signedIn = await h.signIn(old);
    retire(h, old);
    // Someone else still has a passkey here, so the sign-in page offers a challenge.
    h.addUser("sam", "member");
    await h.enroll("sam");

    // The software authenticator signs for whatever host it's asked to, so
    // only heel's own check stands between it and a session.
    await expect(h.signIn(old)).rejects.toThrow("sign-in refused");
    // A session from before the move gets no challenge: the person has no passkey here.
    const confirm = await h.ceremony(
      signedIn,
      { url: "/devices/challenge", body: {} },
      "/devices/confirm",
    );
    expect(confirm.status).toBe(400);
  });

  it("keeps a passkey from before heel recorded its address working, and never retires it", async () => {
    const h = humanPlaneHarness();
    const key = await h.enroll();
    // Passkeys enrolled before heel stored a relying party have none; an upgrade must not lock them out.
    h.t.db.update(passkeys).set({ rpId: null }).where(eq(passkeys.id, key.id)).run();

    const owner = await h.signIn(key);
    const confirm = await h.ceremony(
      owner,
      { url: "/devices/challenge", body: {} },
      "/devices/confirm",
    );
    expect(confirm.status).toBe(200);
    const page = await (await h.fetch("/devices", { as: owner })).text();
    expect(page).not.toContain("Passkeys from an old address");
    const removed = await h.ceremony(
      owner,
      { url: "/devices/passkeys/challenge", body: { passkeyId: key.id } },
      "/devices/passkeys/remove",
    );
    expect(removed.status).toBe(404);
    expect(passkeyIds(h)).toEqual([key.id]);
    expect(await ping(h)).toMatchObject({ result: { passkeys: 1, retiredPasskeys: 0 } });
  });

  it("lists it on Devices as from an old address, and removes it after a passkey that works here", async () => {
    const h = humanPlaneHarness();
    const old = await h.enroll();
    retire(h, old);
    const current = await h.enroll();
    const owner = await h.signIn(current);

    const page = await (await h.fetch("/devices", { as: owner })).text();
    expect(page).toContain("Passkeys from an old address");
    expect(page).toContain("Old address, can't be used.");
    expect(page).toContain("localhost");
    expect(page).toContain(`data-passkey-id="${old.id}"`);
    expect(page).not.toContain(`data-passkey-id="${current.id}"`);

    const removed = await h.ceremony(
      owner,
      { url: "/devices/passkeys/challenge", body: { passkeyId: old.id } },
      "/devices/passkeys/remove",
    );
    expect(removed.status).toBe(200);
    expect(passkeyIds(h)).toEqual([current.id]);
    const after = await (await h.fetch("/devices", { as: owner })).text();
    expect(after).not.toContain("Passkeys from an old address");
  });

  it("won't remove a passkey that still works here", async () => {
    const h = humanPlaneHarness();
    const current = await h.enroll();
    const owner = await h.signIn(current);

    const refused = await h.ceremony(
      owner,
      { url: "/devices/passkeys/challenge", body: { passkeyId: current.id } },
      "/devices/passkeys/remove",
    );
    expect(refused.status).toBe(404);
    expect(passkeyIds(h)).toEqual([current.id]);
  });

  it("won't remove someone else's old passkey", async () => {
    const h = humanPlaneHarness();
    h.addUser("sam", "member");
    const theirs = await h.enroll("sam");
    retire(h, theirs);
    const owner = await h.signIn(await h.enroll());

    const refused = await h.ceremony(
      owner,
      { url: "/devices/passkeys/challenge", body: { passkeyId: theirs.id } },
      "/devices/passkeys/remove",
    );
    expect(refused.status).toBe(404);
    expect(passkeyIds(h)).toContain(theirs.id);
  });

  it("counts only passkeys that work here for heel status, and says how many are retired", async () => {
    const h = humanPlaneHarness();
    retire(h, await h.enroll());
    await h.enroll();

    expect(await ping(h)).toMatchObject({
      ok: true,
      result: { passkeys: 1, retiredPasskeys: 1 },
    });
  });
});
