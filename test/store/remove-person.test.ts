import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { authenticateAgent } from "../../src/gateway/agent-tokens.ts";
import { addAgent } from "../../src/gateway/agents.ts";
import { addPerson } from "../../src/store/people.ts";
import { listPersonDetails, removePerson } from "../../src/store/remove-person.ts";
import { passkeys, users } from "../../src/store/schema/org.ts";
import { sessions } from "../../src/store/schema/sign-in.ts";
import { findLiveSession, saveSession } from "../../src/store/sessions.ts";
import { type TestStore, testStore } from "../helpers/store.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const LATER = new Date("2026-12-02T12:00:00Z");

function member(t: TestStore, name: string): string {
  const added = addPerson(t.db, t.orgId, name, NOW);
  if (!added.ok) throw new Error(added.message);
  return added.id;
}

function passkey(t: TestStore, userId: string, rpId: string | null, lastUsedAt: Date | null) {
  t.db
    .insert(passkeys)
    .values({
      id: `pk-${userId}-${rpId}-${lastUsedAt?.getTime()}`,
      orgId: t.orgId,
      userId,
      publicKey: Buffer.from("key"),
      counter: 0,
      transports: [],
      rpId,
      createdAt: NOW,
      lastUsedAt,
    })
    .run();
}

function session(t: TestStore, userId: string, id: string) {
  saveSession(t.db, {
    id,
    orgId: t.orgId,
    userId,
    method: "passkey",
    csrfToken: "csrf",
    now: NOW,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
  });
}

describe("heel user list", () => {
  it("lists everyone with role, passkeys and their addresses, last use and status", () => {
    const t = testStore();
    const sam = member(t, "sam");
    passkey(t, sam, "heel.example.com", NOW);
    passkey(t, sam, null, LATER);
    const people = listPersonDetails(t.db, t.orgId);
    expect(people.map((p) => [p.name, p.role, p.disabled])).toEqual([
      ["owner", "admin", false],
      ["sam", "member", false],
    ]);
    const listed = people[1];
    expect(listed?.passkeys.map((k) => k.rpId)).toEqual(["heel.example.com", null]);
    expect(listed?.lastUsedAt).toBe(LATER.toISOString());
    expect(people[0]?.lastUsedAt).toBeNull();
  });
});

describe("heel user remove", () => {
  it("deletes a person nothing else names, with their passkeys and sessions, freeing the name", () => {
    const t = testStore();
    const perf = member(t, "perf2");
    passkey(t, perf, "localhost", NOW);
    session(t, perf, "sess-perf2");
    expect(removePerson(t.db, t.orgId, "perf2", NOW)).toEqual({
      ok: true,
      name: "perf2",
      outcome: "deleted",
      passkeys: 1,
      sessions: 1,
    });
    expect(t.db.select().from(users).where(eq(users.id, perf)).get()).toBeUndefined();
    expect(t.db.select().from(passkeys).where(eq(passkeys.userId, perf)).all()).toEqual([]);
    expect(t.db.select().from(sessions).where(eq(sessions.userId, perf)).all()).toEqual([]);
    expect(addPerson(t.db, t.orgId, "perf2", NOW).ok).toBe(true);
  });

  it("disables a person their agents still name, ends their sign-in and refuses their agents", () => {
    const t = testStore();
    const sam = member(t, "sam");
    const { token } = addAgent(t.db, { orgId: t.orgId, ownerId: sam, name: "sams-agent" }, NOW);
    passkey(t, sam, "localhost", NOW);
    session(t, sam, "sess-sam");
    const removed = removePerson(t.db, t.orgId, "sam", NOW);
    expect(removed).toMatchObject({ ok: true, outcome: "disabled", passkeys: 1, sessions: 1 });
    const row = t.db.select().from(users).where(eq(users.id, sam)).get();
    expect(row?.disabledAt).toEqual(NOW);
    expect(findLiveSession(t.db, "sess-sam", NOW)).toBeNull();
    expect(t.db.select().from(passkeys).where(eq(passkeys.userId, sam)).all()).toEqual([]);
    expect(listPersonDetails(t.db, t.orgId).find((p) => p.name === "sam")?.disabled).toBe(true);
    expect(authenticateAgent(t.db, `Bearer ${token}`)).toMatchObject({
      ok: false,
      code: "revoked",
    });
  });

  it("disables, never deletes, someone a sign-in provider knows, so they can't come back", () => {
    const t = testStore();
    const ada = member(t, "ada");
    t.db.update(users).set({ oidcSubject: "idp|ada" }).where(eq(users.id, ada)).run();
    expect(removePerson(t.db, t.orgId, "ada", NOW)).toMatchObject({ outcome: "disabled" });
  });

  it("refuses the last admin and changes nothing", () => {
    const t = testStore();
    passkey(t, t.ownerId, "localhost", NOW);
    expect(removePerson(t.db, t.orgId, "owner", NOW)).toMatchObject({
      ok: false,
      code: "last_admin",
    });
    expect(t.db.select().from(passkeys).where(eq(passkeys.userId, t.ownerId)).all()).toHaveLength(
      1,
    );
  });

  it("removes an admin while another admin is left", () => {
    const t = testStore();
    const second = member(t, "second");
    t.db.update(users).set({ role: "admin" }).where(eq(users.id, second)).run();
    expect(removePerson(t.db, t.orgId, "second", NOW)).toMatchObject({ ok: true });
    expect(removePerson(t.db, t.orgId, "owner", NOW)).toMatchObject({ code: "last_admin" });
  });

  it("says when there's no one by that name", () => {
    const t = testStore();
    expect(removePerson(t.db, t.orgId, "nobody", NOW)).toMatchObject({
      ok: false,
      code: "not_found",
    });
  });
});
