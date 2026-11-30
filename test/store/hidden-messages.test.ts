import { describe, expect, it } from "vitest";
import {
  hiddenCount,
  hiddenFor,
  pruneHidden,
  recordHidden,
} from "../../src/store/hidden-messages.ts";
import { addPerson } from "../../src/store/people.ts";
import { deleteAccount } from "../../src/store/remove-account.ts";
import { addAccount, testStore } from "../helpers/store.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-11-29T12:00:00.000Z");
const ENTRY = { file: "rules/owner.yaml", key: "k1", line: 3 };

function setUp() {
  const t = testStore();
  const accountId = addAccount(t, "gmail-work", "gmail");
  const hide = (messageId: string | null, at: Date, entry: typeof ENTRY | null = ENTRY) =>
    recordHidden(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, accountId, entry, verdict: "matched", messageId },
      at,
    );
  return { t, accountId, hide };
}

describe("the 30-day log of hidden messages", () => {
  it("keeps one row per message and entry, moving its time up", () => {
    const { t, hide } = setUp();
    expect(hide("m1", new Date(NOW.getTime() - DAY))).toEqual({ ok: true });
    hide("m1", NOW);
    hide("m1", NOW, { ...ENTRY, key: "k2" });
    const rows = hiddenFor(t.db, t.ownerId, NOW);
    expect(rows.map((r) => [r.messageId, r.entryKey, r.hiddenAt.getTime()])).toEqual([
      ["m1", "k2", NOW.getTime()],
      ["m1", "k1", NOW.getTime()],
    ]);
    expect(hiddenCount(t.db, t.ownerId, NOW)).toBe(2);
  });

  it("de-duplicates a message heel couldn't judge, under no entry", () => {
    const { t, hide } = setUp();
    hide("m1", NOW, null);
    hide("m1", NOW, null);
    expect(hiddenFor(t.db, t.ownerId, NOW).map((r) => [r.entryFile, r.entryKey])).toEqual([
      ["", "unjudged"],
    ]);
  });

  it("drops rows past 30 days when it writes, and at boot", () => {
    const { t, hide } = setUp();
    hide("old", new Date(NOW.getTime() - 31 * DAY));
    hide("older", new Date(NOW.getTime() - 40 * DAY));
    expect(pruneHidden(t.db, NOW)).toBe(2);
    hide("old", new Date(NOW.getTime() - 31 * DAY));
    hide("new", NOW);
    expect(hiddenFor(t.db, t.ownerId, new Date(0)).map((r) => r.messageId)).toEqual(["new"]);
  });

  it("counts only the owner's own accounts", () => {
    const { t, hide } = setUp();
    hide("m1", NOW);
    const bob = addPerson(t.db, t.orgId, "bob", NOW);
    if (!bob.ok) throw new Error(bob.message);
    expect(hiddenCount(t.db, t.ownerId, NOW)).toBe(1);
    expect(hiddenCount(t.db, bob.id, NOW)).toBe(0);
    expect(hiddenFor(t.db, bob.id, NOW)).toEqual([]);
  });

  it("goes with the account", () => {
    const { t, accountId, hide } = setUp();
    hide("m1", NOW);
    deleteAccount(t.db, t.orgId, { id: accountId, alias: "gmail-work" }, NOW);
    expect(hiddenCount(t.db, t.ownerId, NOW)).toBe(0);
  });

  it("returns a failure instead of throwing when the write fails", () => {
    const { t } = setUp();
    const failed = recordHidden(
      t.db,
      {
        orgId: t.orgId,
        ownerId: t.ownerId,
        accountId: "acc_missing",
        entry: ENTRY,
        verdict: "matched",
        messageId: "m1",
      },
      NOW,
    );
    expect(failed).toMatchObject({ ok: false, code: "store_failed" });
  });
});
