import { approvalRequest } from "../approval-request.ts";
import type { PauseNotice, Viewer } from "../layout.ts";
import {
  DENIED_DRAFT_REQUEST,
  DRAFT_REQUEST,
  HINTED_REQUEST,
  HINTS_UNAVAILABLE_REQUEST,
  LONG_EMAIL_REQUEST,
  LONG_REASON_REQUEST,
  SPARSE_REQUEST,
  TASK_REQUEST,
} from "./call-edge-fixtures.ts";
import {
  APPROVED_REQUEST,
  DENIED_REQUEST,
  EXECUTED_REQUEST,
  EXPIRED_REQUEST,
  GENERIC_REQUEST,
  HTTP_REQUEST,
  MERGE_REQUEST,
  ORG_REQUEST,
  PENDING_REQUEST,
} from "./call-fixtures.ts";
import { AGENT_PAUSE, NOW } from "./fixtures.ts";

import { ADMIN, ALICE, LOAD_ERROR, PREVIEW_CEREMONY, type Story } from "./story.ts";

export const approval = (
  state: string,
  label: string,
  request: Parameters<typeof approvalRequest>[0]["load"],
  pause: PauseNotice | null = null,
  viewer: Viewer = ALICE,
  extra: Partial<Parameters<typeof approvalRequest>[0]> = {},
): Story => ({
  component: "approval-request",
  state,
  label,
  title: "Approval request",
  viewer,
  current: "approvals",
  pause,
  body: () =>
    approvalRequest({
      now: NOW,
      load: request,
      pause,
      onDecide: PREVIEW_CEREMONY.decide,
      ...extra,
    }),
});

/** The approval page for a call, in every state the acceptance criteria name and more. */
export const CALL_STORIES: readonly Story[] = [
  approval("pending", "Waiting for a decision", { ok: true, request: PENDING_REQUEST }),
  approval("approved", "Approved, waiting for the agent to re-send", {
    ok: true,
    request: APPROVED_REQUEST,
  }),
  approval("denied", "Denied", { ok: true, request: DENIED_REQUEST }),
  approval("expired", "Expired before a decision", { ok: true, request: EXPIRED_REQUEST }),
  approval(
    "paused",
    "Pending while its agent is paused",
    { ok: true, request: PENDING_REQUEST },
    AGENT_PAUSE,
  ),
  approval("hints", "With hints from an approval adapter", { ok: true, request: HINTED_REQUEST }),
  approval("hints-unavailable", "Hints unavailable", {
    ok: true,
    request: HINTS_UNAVAILABLE_REQUEST,
  }),
  approval("merge", "A GitHub merge, with the agent's reason", {
    ok: true,
    request: MERGE_REQUEST,
  }),
  approval("generic", "A tool with no dedicated view", { ok: true, request: GENERIC_REQUEST }),
  approval("http", "An HTTP proxy write, body decoded", { ok: true, request: HTTP_REQUEST }),
  approval("error", "The request couldn't be loaded", { ok: false, message: LOAD_ERROR }),
  approval("executed", "Ran once", { ok: true, request: EXECUTED_REQUEST }),
  approval("draft", "An email draft, as in the owner's report", {
    ok: true,
    request: DRAFT_REQUEST,
  }),
  approval("draft-denied", "The same draft, denied", { ok: true, request: DENIED_DRAFT_REQUEST }),
  approval("task", "Step 3 of a longer task (run_code), waiting", {
    ok: true,
    request: TASK_REQUEST,
  }),
  approval(
    "task-background",
    "Step 3 of a background task, waiting",
    { ok: true, request: TASK_REQUEST },
    null,
    ALICE,
    { background: true },
  ),
  approval("long-email", "Forty-one recipients, a long subject and body", {
    ok: true,
    request: LONG_EMAIL_REQUEST,
  }),
  // Design variant B: the email header as one labelled row per field.
  approval(
    "draft-rows",
    "Variant B: the draft with one labelled row per field",
    { ok: true, request: DRAFT_REQUEST },
    null,
    ALICE,
    { emailLayout: "rows" },
  ),
  approval(
    "pending-rows",
    "Variant B: the send with one labelled row per field",
    { ok: true, request: PENDING_REQUEST },
    null,
    ALICE,
    { emailLayout: "rows" },
  ),
  approval("sparse", "A tool call with many empty fields", { ok: true, request: SPARSE_REQUEST }),
  approval("long-reason", "A 50-word reason and a long agent name", {
    ok: true,
    request: LONG_REASON_REQUEST,
  }),
  approval(
    "details-open",
    "Details open, Technical closed",
    { ok: true, request: DRAFT_REQUEST },
    null,
    ALICE,
    { folds: new Map([["details", true]]) },
  ),
  approval(
    "denied-asked-open",
    "Denied, with What was asked open",
    { ok: true, request: DENIED_DRAFT_REQUEST },
    null,
    ALICE,
    { folds: new Map([["asked", true]]) },
  ),
  approval(
    "org-ask",
    "Org ask: approve once only",
    { ok: true, request: ORG_REQUEST },
    null,
    ADMIN,
  ),
];
