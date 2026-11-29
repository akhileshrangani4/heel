import type { ApprovalNotice } from "../../src/notify/message.ts";

/** The approval notice the notice and sender tests share. */

export const NOTICE: ApprovalNotice = {
  kind: "approval",
  agent: "inbox-bot",
  action: "email.send",
  tool: "send_message",
  method: null,
  account: "gmail-work",
  reason: null,
  url: "https://heel.example.com/approvals/apr_1",
  tag: "approval:apr_1",
};
