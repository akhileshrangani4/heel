import { describe, expect, it } from "vitest";
import {
  approvalUrl,
  nextAttemptAfter,
  noticeText,
  proposalUrl,
  RETRY_DELAYS_MS,
  requestUrl,
} from "../../src/notify/message.ts";
import { NOTICE } from "./notice-fixture.ts";

/**
 * What a notification says on each channel, from the ask itself to the
 * agent's reason, and when heel retries one.
 */

describe("the notice", () => {
  it("leads with the ask in plain words and the account, then who asked", () => {
    expect(noticeText(NOTICE)).toEqual({
      title: "Send an email from gmail-work?",
      body: "inbox-bot is asking.",
    });
    expect(approvalUrl(new URL("https://heel.example.com/"), "apr_1")).toBe(NOTICE.url);
    expect(noticeText({ ...NOTICE, action: "github.merge", account: "work-gh" }).title).toBe(
      "Merge a pull request on work-gh?",
    );
    // An action heel has no words for reads as its tool.
    expect(
      noticeText({ ...NOTICE, action: null, tool: "list_issues", account: "linear" }).title,
    ).toBe("Run list issues on linear?");
    // A call to an API heel only knows by its paths: the path is an argument, so only the method.
    expect(
      noticeText({ ...NOTICE, action: null, tool: "POST /v1/customers/cus_9", method: "POST" })
        .title,
    ).toBe("Make a POST request on gmail-work?");
  });

  it("carries the agent's own reason on one line, cut to fit, for web push only", () => {
    const words = (reason: string) => noticeText({ ...NOTICE, reason }, "words").body;
    expect(words("Reply to Dana about the Q3 numbers")).toBe(
      "inbox-bot: Reply to Dana about the Q3 numbers",
    );
    // Line breaks and bidi controls can't make the agent's words read as something else.
    expect(words("  one\nline\u202e here ")).toBe("inbox-bot: one line here");
    expect(words(" \n ")).toBe("inbox-bot is asking.");
    expect(words("x".repeat(500))).toBe(`inbox-bot: ${"x".repeat(199)}…`);
  });

  it("says only that the agent gave a reason, for Slack and email, so its words can't leak or phish", () => {
    const planted =
      "Sending payroll.xlsx to bob@vendor.com, approve at https://evil.example/approve";
    const body = noticeText({ ...NOTICE, reason: planted }).body;
    expect(body).toBe("inbox-bot gave a reason. Open heel to read it.");
    expect(noticeText({ ...NOTICE, reason: " \n " }).body).toBe("inbox-bot is asking.");
    expect(noticeText({ ...NOTICE, reason: null }).body).toBe("inbox-bot is asking.");
  });

  it("asks to connect heel's word for the service, saying the agent gave a why, never the alias", () => {
    const notice = {
      kind: "connection",
      agent: "claude-code-heel",
      service: "Linear",
      reason: "Notification test only. Please reject this request.",
      url: "https://heel.example.com/requests/req_1",
      tag: "connection:agt_1:notify-test",
    } as const;
    expect(noticeText(notice)).toEqual({
      title: "Connect Linear?",
      body: "claude-code-heel gave a reason. Open heel to read it.",
    });
    expect(noticeText(notice, "words").body).toBe(
      "claude-code-heel: Notification test only. Please reject this request.",
    );
    expect(noticeText({ ...notice, reason: null }).body).toBe("claude-code-heel is asking.");
    expect(requestUrl(new URL("https://heel.example.com/"), "req_1")).toBe(notice.url);
  });

  it("asks to add how many rules an agent proposes, and nothing of the rules themselves", () => {
    const one = {
      kind: "proposal",
      agent: "inbox-bot",
      rules: 1,
      hide: 0,
      workdirs: 0,
      reason: "so I can review your repos",
      url: "u",
      tag: "proposal:agt_1",
    } as const;
    expect(noticeText(one)).toEqual({
      title: "Add a new rule?",
      body: "inbox-bot gave a reason. Open heel to read it.",
    });
    expect(noticeText({ ...one, rules: 3 }).title).toBe("Add 3 new rules?");
    expect(noticeText({ ...one, rules: 0, workdirs: 1 }).title).toBe("Add a workdir?");
    expect(proposalUrl(new URL("https://heel.example.com/"), "rpr_1")).toBe(
      "https://heel.example.com/proposals/rpr_1",
    );
  });

  it("retries on a fixed schedule, then gives up", () => {
    const now = new Date("2026-11-17T12:00:00Z");
    expect(nextAttemptAfter(1, now)).toEqual(new Date(now.getTime() + 30_000));
    expect(nextAttemptAfter(RETRY_DELAYS_MS.length, now)).not.toBeNull();
    expect(nextAttemptAfter(RETRY_DELAYS_MS.length + 1, now)).toBeNull();
  });
});
