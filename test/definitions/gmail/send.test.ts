import { describe, expect, it } from "vitest";
import { ALICE, MESSAGE, SENDS, setUp } from "./send-setup.ts";

/**
 * Gmail's sending tools (D9a-2) through the real pipeline, against a fake
 * mailbox that records the exact bytes heel posts. Each test checks both
 * what rules saw and what Gmail was asked to send.
 */

describe("send", () => {
  it("I-19: sends to exactly the recipients rules saw, Bcc included", async () => {
    const { call, gmail } = setUp();
    const result = await call("send", {
      ...MESSAGE,
      cc: ["carol@company.com"],
      bcc: ["x@else.com"],
    });
    expect(result).toMatchObject({ status: "allowed", result: { id: expect.any(String) } });
    expect(gmail.sent).toHaveLength(1);
    const headers = gmail.sent[0]?.headers ?? {};
    expect(headers["from"]).toBe(ALICE);
    expect(headers["to"]).toBe("bob@company.com");
    expect(headers["cc"]).toBe("carol@company.com");
    expect(headers["bcc"]).toBe("x@else.com");
  });

  it("I-19: a Bcc-only client address trips any_domain_in", async () => {
    const { call, gmail } = setUp(`rules:
  - match: { action: email.send, recipients: { any_domain_in: [clientco.com] } }
    then: deny
${SENDS.replace("rules:\n", "")}`);
    const result = await call("send", { ...MESSAGE, bcc: ["ceo@clientco.com"] });
    expect(result).toMatchObject({ status: "denied" });
    expect(gmail.sent).toEqual([]);
  });

  it("refuses a from the mailbox can't send as, including an unverified alias", async () => {
    const { call, gmail } = setUp();
    for (const from of ["someone@company.com", "pending@alias.example"]) {
      expect(await call("send", { ...MESSAGE, from })).toEqual({
        status: "denied",
        reason: "sender_not_allowed",
        rule: null,
      });
    }
    expect(await call("send", { ...MESSAGE, from: "alice@alias.example" })).toMatchObject({
      status: "allowed",
    });
    expect(gmail.sent).toHaveLength(1);
  });

  it("refuses a subject that would add a header", async () => {
    const { call, gmail } = setUp();
    const result = await call("send", { ...MESSAGE, subject: "Hi\r\nBcc: evil@else.com" });
    expect(result).toMatchObject({ status: "denied", reason: "unsupported" });
    expect(gmail.sent).toEqual([]);
  });

  it("reports Gmail refusing the send, and never retries a send", async () => {
    const refused = setUp();
    refused.gmail.sendBehavior = "refuse";
    expect(await refused.call("send", MESSAGE)).toEqual({
      status: "upstream_error",
      upstreamStatus: 400,
      body: { error: { code: 400, message: "Invalid To header" } },
    });

    const dropped = setUp();
    dropped.gmail.sendBehavior = "drop";
    expect(await dropped.call("send", MESSAGE)).toEqual({ status: "upstream_outcome_unknown" });
    expect(dropped.gmail.requests.filter((r) => r.startsWith("POST"))).toHaveLength(1);
  });
});

describe("reply and reply_all", () => {
  it("I-19: reply goes to Reply-To, in the thread, with the threading headers", async () => {
    const { call, gmail } = setUp();
    const result = await call("reply", { message_id: "t1-b", from: ALICE, body: "Thanks" });
    expect(result).toMatchObject({ status: "allowed" });
    const sent = gmail.sent[0];
    expect(sent?.threadId).toBe("t1");
    expect(sent?.headers["to"]).toBe("bob-replies@company.com");
    expect(sent?.headers["subject"]).toBe("Re: Plan");
    expect(sent?.headers["in-reply-to"]).toBe("<b@mail.company.com>");
    expect(sent?.headers["references"]).toBe("<a@mail.company.com> <b@mail.company.com>");
  });

  it("reply_all adds the original To and Cc, minus the mailbox's own addresses", async () => {
    const { call, gmail } = setUp();
    await call("reply_all", { message_id: "t1-b", from: ALICE, body: "Thanks all" });
    const headers = gmail.sent[0]?.headers ?? {};
    expect(headers["to"]).toBe("bob-replies@company.com");
    expect(headers["cc"]).toBe("carol@company.com, dave@vendor.com");
  });

  it("I-42: denies a reply to a hidden message, sending nothing", async () => {
    const { call, gmail } = setUp(
      `${SENDS}hide:\n  - email: { from: { any_of: [dave@vendor.com] } }\n`,
    );
    expect(await call("reply", { message_id: "t2-a", from: ALICE, body: "Hi" })).toEqual({
      status: "denied",
      reason: "not_available",
      rule: null,
    });
    expect(gmail.sent).toEqual([]);
  });
});

describe("all_in_thread", () => {
  const OWNER = `rules:
  - match: { action: email.send, recipients: { all_in_thread: true } }
    then: allow
`;

  it("passes when every recipient was on a message the mailbox sent in the thread", async () => {
    const { call } = setUp(OWNER);
    const result = await call("reply", { message_id: "t1-a", from: ALICE, body: "Ping" });
    expect(result).toMatchObject({ status: "allowed" });
  });

  it("I-21: fails for someone who only wrote in", async () => {
    const { call, gmail } = setUp(OWNER);
    // Dave was cc'd by Bob, never by Alice.
    const result = await call("reply_all", { message_id: "t1-b", from: ALICE, body: "Hi" });
    expect(result).toMatchObject({ status: "denied" });
    expect(await call("reply", { message_id: "t2-a", from: ALICE, body: "Hi" })).toMatchObject({
      status: "denied",
    });
    expect(gmail.sent).toEqual([]);
  });

  it("I-21: fails for a new message, which has no thread", async () => {
    const { call } = setUp(OWNER);
    expect(await call("send", { ...MESSAGE, to: ["bob@company.com"] })).toMatchObject({
      status: "denied",
    });
  });
});
