import { describe, expect, it } from "vitest";
import type { FakeMessage } from "../../helpers/fake-gmail-mailbox.ts";
import { ALICE, MESSAGE, SENDS, setUp, THREAD } from "./send-setup.ts";

/**
 * Gmail's sending tools (D9a-2) through the real pipeline, against a fake
 * mailbox that records the exact bytes heel posts. Each test checks both
 * what rules saw and what Gmail was asked to send.
 */

describe("forward", () => {
  it("attaches the original whole and sends to the named recipients", async () => {
    const { call, gmail } = setUp();
    const result = await call("forward", {
      message_id: "t2-a",
      from: ALICE,
      to: ["finance@company.com"],
      body: "FYI",
    });
    expect(result).toMatchObject({ status: "allowed" });
    const sent = gmail.sent[0];
    expect(sent?.headers["to"]).toBe("finance@company.com");
    expect(sent?.headers["subject"]).toBe("Fwd: Quote");
    expect(sent?.raw).toContain("message/rfc822");
    expect(sent?.raw).toContain("Our quote");
  });

  it("sends nothing when the original changed after heel checked it", async () => {
    const { call, gmail } = setUp();
    let reads = 0;
    gmail.afterRawRead = () => {
      reads += 1;
      if (reads === 2) gmail.add({ ...(THREAD[2] as FakeMessage), text: "Changed quote" });
    };
    const result = await call("forward", {
      message_id: "t2-a",
      from: ALICE,
      to: ["f@company.com"],
    });
    expect(result).toMatchObject({ status: "upstream_error", upstreamStatus: 409 });
    expect(gmail.sent).toEqual([]);
  });

  it("sends nothing when the original is gone after heel checked it", async () => {
    const { call, gmail } = setUp();
    let reads = 0;
    gmail.afterRawRead = () => {
      reads += 1;
      // Prepare reads the raw message twice; the send's own read finds it gone.
      if (reads === 2) gmail.messages.delete("t2-a");
    };
    const result = await call("forward", {
      message_id: "t2-a",
      from: ALICE,
      to: ["f@company.com"],
    });
    expect(result).toEqual({
      status: "upstream_error",
      upstreamStatus: 404,
      body: { error: "the message is gone; nothing was sent" },
    });
    expect(gmail.sent).toEqual([]);
  });
});

describe("drafts", () => {
  it("are email.draft, so a rule on email.send doesn't cover them", async () => {
    const { call, gmail } = setUp(`rules:
  - match: { action: email.send }
    then: allow
`);
    expect(await call("create_draft", MESSAGE)).toMatchObject({ status: "denied" });
    expect(gmail.drafts.size).toBe(0);
  });

  it("create and update store the composed message; delete removes it", async () => {
    const { call, gmail } = setUp();
    const created = await call("create_draft", MESSAGE);
    const draftId = (created as { result: { draft_id: string } }).result.draft_id;
    expect(gmail.drafts.get(draftId)?.raw).toContain("Hello");
    await call("update_draft", { draft_id: draftId, ...MESSAGE, body: "Hello again" });
    expect(gmail.drafts.get(draftId)?.raw).toContain("Hello again");
    await call("delete_draft", { draft_id: draftId });
    expect(gmail.drafts.has(draftId)).toBe(false);
    expect(gmail.sent).toEqual([]);
  });
});

describe("send_draft", () => {
  const RAW = [
    `From: Alice <${ALICE}>`,
    "To: bob@company.com",
    "Bcc: ceo@clientco.com",
    "Subject: Numbers",
    "",
    "The numbers",
  ].join("\r\n");

  function withDraft(owner = SENDS) {
    const h = setUp(owner);
    h.gmail.drafts.set("d1", { id: "d1", threadId: "t9", raw: RAW });
    return h;
  }

  it("I-19: checks the draft's own headers, Bcc included", async () => {
    const { call, gmail } = withDraft(`rules:
  - match: { action: email.send, recipients: { any_domain_in: [clientco.com] } }
    then: deny
${SENDS.replace("rules:\n", "")}`);
    expect(await call("send_draft", { draft_id: "d1" })).toMatchObject({ status: "denied" });
    expect(gmail.sent).toEqual([]);
  });

  it("sends exactly the checked bytes, then deletes the draft", async () => {
    const { call, gmail } = withDraft();
    expect(await call("send_draft", { draft_id: "d1" })).toMatchObject({ status: "allowed" });
    expect(gmail.sent[0]?.raw).toBe(RAW);
    expect(gmail.sent[0]?.threadId).toBe("t9");
    expect(gmail.drafts.has("d1")).toBe(false);
  });

  it("sends nothing when the draft changed after heel checked it", async () => {
    const { call, gmail } = withDraft();
    let reads = 0;
    gmail.afterRawRead = () => {
      reads += 1;
      // The draft read, then the two pinning reads; change it after all three.
      if (reads === 3) {
        gmail.drafts.set("d1", { id: "d1", threadId: "t9", raw: RAW.replace("bob@", "eve@") });
      }
    };
    expect(await call("send_draft", { draft_id: "d1" })).toMatchObject({
      status: "upstream_error",
      upstreamStatus: 409,
    });
    expect(gmail.sent).toEqual([]);
  });

  it("still reports the send when deleting the draft fails", async () => {
    const { call, gmail } = withDraft();
    gmail.draftDeletes = false;
    expect(await call("send_draft", { draft_id: "d1" })).toMatchObject({ status: "allowed" });
    expect(gmail.sent).toHaveLength(1);
  });
});
