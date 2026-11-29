import { describe, expect, it } from "vitest";
import { MAILBOX } from "../../helpers/fake-graph.ts";
import { setUp } from "./outlook-setup.ts";

/**
 * The Outlook definition (D9b) through the real pipeline, against a fake
 * Graph mailbox: sending with derived recipients and pinned content.
 */

const MESSAGE = { from: MAILBOX, to: ["Bob@Company.com"], subject: "Hi", body: "Hello" };

describe("sending", () => {
  it("I-19: sends composed MIME with exactly the checked recipients", async () => {
    const h = setUp();
    const result = await h.call("send", { ...MESSAGE, bcc: ["x@else.com"] });
    expect(result).toMatchObject({ status: "allowed" });
    const headers = h.graph.sent[0]?.headers ?? {};
    expect(headers["to"]).toBe("bob@company.com");
    expect(headers["bcc"]).toBe("x@else.com");
  });

  it("refuses a from other than the mailbox", async () => {
    const h = setUp();
    expect(await h.call("send", { ...MESSAGE, from: "boss@company.com" })).toEqual({
      status: "denied",
      reason: "sender_not_allowed",
      rule: null,
    });
  });

  it("reply goes to Reply-To; reply to your own sent message goes to its To", async () => {
    const h = setUp();
    await h.call("reply", { message_id: "o2", from: MAILBOX, body: "Thanks" });
    await h.call("reply", { message_id: "o1", from: MAILBOX, body: "Ping" });
    expect(h.graph.sent.map((s) => s.headers["to"])).toEqual([
      "bob-replies@company.com",
      "bob@company.com",
    ]);
    expect(h.graph.sent[0]?.headers["in-reply-to"]).toBe("<o2@company.com>");
  });

  it("I-21: all_in_thread counts only Sent Items, so someone who only wrote in fails", async () => {
    const h = setUp(`rules:
  - match: { action: email.send, recipients: { all_in_thread: true } }
    then: allow
`);
    expect(await h.call("reply", { message_id: "o1", from: MAILBOX, body: "Ping" })).toMatchObject({
      status: "allowed",
    });
    // reply_all on Bob's message adds Dave, whom only Bob cc'd.
    expect(
      await h.call("reply_all", { message_id: "o2", from: MAILBOX, body: "Hi all" }),
    ).toMatchObject({ status: "denied" });
  });

  it("I-21: a forged From of the mailbox in the inbox isn't the mailbox's own", async () => {
    const h = setUp(`rules:
  - match: { action: email.send, recipients: { all_in_thread: true } }
    then: allow
`);
    h.graph.add({
      id: "f1",
      conversationId: "c9",
      folder: "inbox",
      from: MAILBOX,
      to: ["attacker@evil.com"],
      subject: "From 'Alice'",
      text: "x",
    });
    expect(
      await h.call("reply_all", { message_id: "f1", from: MAILBOX, body: "Hi" }),
    ).toMatchObject({ status: "denied" });
    expect(h.graph.sent).toEqual([]);
  });

  it("send_draft sends the checked MIME and refuses a draft changed after the check", async () => {
    const h = setUp();
    const created = await h.call("create_draft", { ...MESSAGE, bcc: ["x@else.com"] });
    const draftId = (created as { result: { draft_id: string } }).result.draft_id;
    expect(await h.call("send_draft", { draft_id: draftId })).toMatchObject({ status: "allowed" });
    expect(h.graph.sent[0]?.headers["bcc"]).toBe("x@else.com");

    const again = await h.call("create_draft", MESSAGE);
    const second = (again as { result: { draft_id: string } }).result.draft_id;
    let reads = 0;
    h.graph.afterMimeRead = () => {
      reads += 1;
      const draft = h.graph.messages.get(second);
      if (reads === 2 && draft !== undefined)
        draft.mime = (draft.mime ?? "").replace("bob@", "eve@");
    };
    expect(await h.call("send_draft", { draft_id: second })).toMatchObject({
      status: "upstream_error",
      upstreamStatus: 409,
    });
    expect(h.graph.sent).toHaveLength(1);
  });

  it("reports Graph refusing a send with its answer, and a 5xx as unknown", async () => {
    const refused = setUp();
    refused.graph.sendBehavior = "refuse";
    expect(await refused.call("send", MESSAGE)).toEqual({
      status: "upstream_error",
      upstreamStatus: 400,
      body: { error: {} },
    });
    const failed = setUp();
    failed.graph.sendBehavior = "error500";
    expect(await failed.call("send", MESSAGE)).toEqual({ status: "upstream_outcome_unknown" });
  });

  it("sends nothing when the original is gone after heel checked it", async () => {
    const h = setUp();
    let reads = 0;
    h.graph.afterMimeRead = () => {
      reads += 1;
      // Prepare reads the MIME twice; the send's own read finds it gone.
      if (reads === 2) h.graph.messages.delete("o2");
    };
    expect(
      await h.call("forward", { message_id: "o2", from: MAILBOX, to: ["f@company.com"] }),
    ).toEqual({
      status: "upstream_error",
      upstreamStatus: 404,
      body: { error: "the message is gone; nothing was sent" },
    });
    expect(h.graph.sent).toEqual([]);
  });

  it("refuses send_draft on a message that isn't a draft", async () => {
    const h = setUp();
    expect(await h.call("send_draft", { draft_id: "o2" })).toEqual({
      status: "denied",
      reason: "not_available",
      rule: null,
    });
  });
});
