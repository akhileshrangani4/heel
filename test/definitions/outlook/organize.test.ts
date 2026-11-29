import { describe, expect, it } from "vitest";
import { setUp } from "./outlook-setup.ts";

/**
 * The Outlook definition (D9b) through the real pipeline, against a fake
 * Graph mailbox: removals by folder id, and inbox rules.
 */

describe("removing and filtering", () => {
  const counted = (h: ReturnType<typeof setUp>) =>
    h.t.store.sqlite
      .prepare(
        "select json_extract(fields, '$.action') as action, items from count_events order by id",
      )
      .all();

  it("trash is email.remove and counts every message", async () => {
    const h = setUp();
    expect(await h.call("trash", { message_ids: ["o1", "o2"] })).toMatchObject({
      status: "allowed",
    });
    expect(counted(h)).toEqual([{ action: "email.remove", items: 2 }]);
    expect(h.graph.messages.get("o1")?.folder).toBe(h.graph.folderId("deleteditems"));
  });

  it("a move is email.remove by folder id, not by name, and email.label otherwise", async () => {
    const h = setUp(`rules:
  - match: { action: email.label }
    then: allow
`);
    expect(
      await h.call("move", { message_ids: ["o2"], folder: h.graph.folderId("projects") }),
    ).toMatchObject({ status: "allowed" });
    expect(
      await h.call("move", { message_ids: ["o2"], folder: h.graph.folderId("deleteditems") }),
    ).toMatchObject({ status: "denied" });
    expect(await h.call("move", { message_ids: ["o2"], folder: "junkemail" })).toMatchObject({
      status: "denied",
    });
  });

  it("I-70: a forwarding inbox rule is email.send and needs a rule that names it", async () => {
    const broad = setUp(`rules:
  - match: { kind: write }
    then: allow
`);
    const rule = {
      name: "Bank to me",
      conditions: { from_addresses: ["bank@example.com"] },
      forward_to: ["me@elsewhere.com"],
    };
    expect(await broad.call("create_rule", rule)).toEqual({
      status: "denied",
      reason: "persistence_unnamed",
      rule: null,
    });
    const named = setUp(`rules:
  - match: { tool: create_rule }
    then: allow
`);
    expect(await named.call("create_rule", rule)).toMatchObject({ status: "allowed" });
    expect(named.graph.rules).toHaveLength(1);
  });
});
