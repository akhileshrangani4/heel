import type { ApprovalRequestView } from "../approval-request.ts";
import { hours, minutes } from "./fixtures.ts";

/**
 * A body longer than any sensible truncation limit, ending in a marker the
 * render tests look for: if it shows, nothing was cut (I-57).
 */
export const LONG_BODY = [
  "Hi Bob,",
  "",
  ...Array.from(
    { length: 40 },
    (_, i) =>
      `Line ${i + 1}: the Q4 renewal schedule, pricing tiers and onboarding dates as discussed on the call.`,
  ),
  "",
  "END-OF-BODY-MARKER",
].join("\n");

/** Forty recipients, so a list that truncated would visibly drop some. */
export const MANY_CC = Array.from({ length: 40 }, (_, i) => `person${i + 1}@vendor.com`);

export const PENDING_REQUEST: ApprovalRequestView = {
  id: "apr_7QxK2mN4pR8s",
  callHash: "b3f1c0a9d84e27f6a1c5e9d0b7f2a3c4d5e6f708192a3b4c5d6e7f8091a2b3c4",
  status: "pending",
  origin: "owner",
  agent: "inbox-bot",
  runId: "run-2026-11-13.r42",
  account: "gmail-work",
  provider: "gmail",
  surface: "code",
  tool: "send",
  action: "email.send",
  rule: { name: "client-sends-ask", file: "rules/alice.yaml", line: 14 },
  reason: "Sending Bob the Q4 renewal schedule and pricing he asked for in yesterday's thread.",
  script: null,
  client: "claude-code",
  args: {
    from: "alice@company.com",
    to: ["bob@vendor.com"],
    cc: MANY_CC,
    bcc: [],
    subject: "Q4 renewal: schedule and pricing",
    body: LONG_BODY,
    attachments: [{ name: "q4-pricing.pdf", type: "application/pdf", size: 482_133 }],
  },
  merge: null,
  email: {
    from: "alice@company.com",
    to: ["bob@vendor.com"],
    cc: MANY_CC,
    bcc: [],
    subject: "Q4 renewal: schedule and pricing",
    body: LONG_BODY,
    bodyFormat: "text",
    attachments: [{ name: "q4-pricing.pdf", type: "application/pdf", size: 482_133 }],
  },
  items: 1,
  counts: [
    { per: "run", total: 3, over: 5 },
    { per: "hour", total: 7, over: 20 },
  ],
  createdAt: minutes(-12),
  expiresAt: hours(24 - 0.2),
  decision: null,
  executedAt: null,
  hints: [],
};

export const APPROVED_REQUEST: ApprovalRequestView = {
  ...PENDING_REQUEST,
  status: "approved",
  decision: { by: "alice", at: minutes(-2) },
  expiresAt: minutes(58),
};

export const DENIED_REQUEST: ApprovalRequestView = {
  ...PENDING_REQUEST,
  status: "denied",
  decision: { by: "alice", at: minutes(-5) },
};

export const EXPIRED_REQUEST: ApprovalRequestView = {
  ...PENDING_REQUEST,
  status: "expired",
  createdAt: hours(-25),
  expiresAt: hours(-1),
};

export const EXECUTED_REQUEST: ApprovalRequestView = {
  ...APPROVED_REQUEST,
  status: "executed",
  executedAt: minutes(-1),
};

/** An org ask: approved once by an admin, never standing. */
/** A GitHub merge, pinned to its head commit, with the agent's reason. */
export const MERGE_REQUEST: ApprovalRequestView = {
  ...PENDING_REQUEST,
  id: "apr_Mrg4hT8wQe1",
  agent: "release-bot",
  runId: null,
  account: "github",
  provider: "github",
  surface: "mcp",
  tool: "merge_pull_request",
  action: "github.merge",
  rule: { name: "prod-merges-ask", file: "rules/alice.yaml", line: 21 },
  reason: "CI passed and Sam approved the review, so merging the billing fix before the release.",
  args: { repo: "acme/web", number: 1234, method: "squash", sha: "9f2c4e1a7b", base: "main" },
  email: null,
  merge: { repo: "acme/web", number: 1234, base: "main", method: "squash", sha: "9f2c4e1a7b" },
  counts: [],
  items: 1,
};

/** A tool with no dedicated view: its arguments read as rows. */
export const GENERIC_REQUEST: ApprovalRequestView = {
  ...PENDING_REQUEST,
  id: "apr_Gen2kP9xVb3",
  agent: "billing-bot",
  runId: null,
  account: "stripe",
  provider: "stripe",
  surface: "mcp",
  tool: "create_refund",
  action: "stripe.refund",
  rule: { name: "refunds-ask", file: "rules/alice.yaml", line: 40 },
  reason: null,
  args: { payment_intent: "pi_3Q8k2L", amount: 4500, reason: "requested_by_customer" },
  email: null,
  merge: null,
  counts: [],
  items: 1,
};

/** An HTTP proxy write: the body reads as JSON, not as the base64 the call carries. */
export const HTTP_REQUEST: ApprovalRequestView = {
  ...GENERIC_REQUEST,
  id: "apr_Htp7mQ2wLs4",
  agent: "ops-bot",
  account: "api",
  provider: "http",
  surface: "http",
  tool: "PUT /items/{id}",
  action: "item.write",
  rule: { name: "writes-ask", file: "rules/alice.yaml", line: 9 },
  args: {
    method: "PUT",
    path: "/items/5",
    query: {},
    contentType: "application/json",
    body: "eyJ0cmFuc2Zlcl90byI6ImF0dGFja2VyQGV2aWwuZXhhbXBsZSIsImFtb3VudCI6OTk5OTl9",
  },
  http: {
    method: "PUT",
    path: "/items/5",
    query: {},
    body: {
      kind: "json",
      text: JSON.stringify({ transfer_to: "attacker@evil.example", amount: 99999 }, null, 2),
    },
  },
};

export const ORG_REQUEST: ApprovalRequestView = {
  ...PENDING_REQUEST,
  id: "apr_Org9fT3kLw2",
  origin: "org",
  agent: "ci-bot",
  account: "github",
  provider: "github",
  surface: "cli",
  tool: "pr merge",
  action: "github.merge",
  rule: { name: "prod-merges-ask-admin", file: "org-rules.yaml", line: 8 },
  reason: null,
  args: {
    argv: ["gh", "pr", "merge", "1234", "--squash", "--match-head-commit", "9f2c4e1"],
    cwd: "/srv/agents/ci-bot/acme-web",
  },
  email: null,
  counts: [],
};
