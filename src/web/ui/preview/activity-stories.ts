import { hideEntryKey } from "../../../core/rules/hide-entry.ts";
import type { ActivityRow } from "../../../store/activity.ts";
import { ACTIVITY_PANELS_SCRIPT, activityPage } from "../activity-page.ts";
import { ruleHistoryPage } from "../rule-history.ts";
import { rulesEditorPage } from "../rules-editor.ts";
import { NOW } from "./fixtures.ts";
import {
  BROKEN_RULES_TEXT,
  decisionPreview,
  EMPTY_RULES_TEXT,
  RULES_TEXT,
  rulesFile,
} from "./rules-fixtures.ts";

import { ago, DAY, pageStory, type Story } from "./story.ts";

const FAMILY_KEY = hideEntryKey({ from: { any_domain_in: ["family.example"] } });

function providerOf(account: string): string {
  if (account.startsWith("github")) return "github";
  return "gmail";
}

let auditId = 100;
const audit = (
  at: Date,
  kind: ActivityRow["kind"],
  agentId: string,
  account: string,
  action: string | null,
  tool: string,
  extra: Partial<ActivityRow> = {},
): ActivityRow => ({
  id: auditId--,
  orgId: "org_1",
  at,
  kind,
  agentId,
  ownerId: "usr_dana",
  runId: null,
  scriptId: null,
  surface: "mcp",
  account,
  provider: providerOf(account),
  tool,
  action,
  args: {},
  callHash: "h",
  rule: { name: "client-sends-ask", file: "rules/dana.yaml", line: 14 },
  approvalId: null,
  standingApprovalId: null,
  approverId: null,
  pauseScope: null,
  reason: null,
  mode: null,
  adapter: null,
  ...extra,
});

export const AGENT_NAMES = [
  { id: "agt_inbox", name: "inbox-bot" },
  { id: "agt_ci", name: "ci-bot" },
  { id: "agt_cal", name: "cal-bot" },
];

const ACTIVITY_ROWS: ActivityRow[] = [
  audit(ago(3 * 60_000), "allow", "agt_inbox", "gmail-work", "email.label", "gmail_label", {
    rule: { name: "label-allow", file: "rules/dana.yaml", line: 34 },
  }),
  audit(ago(12 * 60_000), "ask", "agt_inbox", "gmail-work", "email.send", "gmail_send", {
    approvalId: "apr_7QxK2mN4pR8s",
  }),
  audit(ago(40 * 60_000), "deny", "agt_ci", "github", "github.merge", "merge_pull_request", {
    rule: null,
    reason: "No rule matched, so heel denied it.",
  }),
  audit(ago(26 * 3_600_000), "approved", "agt_inbox", "gmail-work", "email.send", "gmail_send", {
    approverId: "usr_dana",
  }),
  audit(
    ago(27 * 3_600_000),
    "would_deny",
    "agt_cal",
    "calendar",
    "calendar.delete",
    "delete_event",
    { mode: "shadow", rule: { name: "no-deletes", file: "rules/dana.yaml", line: 40 } },
  ),
  audit(ago(3 * DAY), "paused", "agt_inbox", "gmail-work", "email.send", "gmail_send", {
    pauseScope: "agent",
    rule: null,
  }),
  audit(ago(4 * DAY), "expired", "agt_ci", "github", "github.merge", "merge_pull_request"),
];

/** More than five rows stand for a page with older decisions after it. */
function olderPage(rows: readonly ActivityRow[]): number | null {
  if (rows.length > 5) return 90;
  return null;
}

const activity = (
  state: string,
  label: string,
  rows: readonly ActivityRow[],
  filter: Parameters<typeof activityPage>[0]["filter"] = {},
  extra: Partial<Parameters<typeof activityPage>[0]> = {},
): Story => ({
  ...pageStory("activity", state, label, "Activity", "activity", () =>
    activityPage({
      rows,
      agents: AGENT_NAMES,
      accounts: ["gmail-work", "github", "calendar"],
      now: NOW,
      filter,
      nextBefore: olderPage(rows),
      hidden: 0,
      suggestions: [],
      canExport: true,
      ...extra,
    }),
  ),
  script: ACTIVITY_PANELS_SCRIPT,
});

const LONG_AGENT = {
  id: "agt_long",
  name: "quarterly-finance-reconciliation-and-vendor-followup-assistant-v2",
};
const LONG_ACCOUNT = "finance-shared-mailbox-for-accounts-payable@very-long-company-domain.example";

/** Long names, a long rule path and reason, and a hundred rows across many days. */
const LONG_ROWS: ActivityRow[] = [
  audit(ago(2 * 60_000), "deny", LONG_AGENT.id, LONG_ACCOUNT, "email.send", "gmail_send", {
    rule: {
      name: "never-send-outside-the-company-without-asking-the-finance-lead-first",
      file: "rules/teams/finance/accounts-payable/outbound-mail.yaml",
      line: 1204,
    },
    reason:
      "The recipient domain very-long-vendor-domain-name-for-testing-wrapping.example isn't on the allow list, so heel denied it.",
    approvalId: "apr_7QxK2mN4pR8sVeryLongApprovalIdentifier000001",
    scriptId: "scr_very_long_script_identifier_0001",
  }),
  ...Array.from({ length: 99 }, (_, i) =>
    audit(
      ago((i + 1) * 3 * 3_600_000),
      (["allow", "deny", "ask", "approved", "would_deny"] as const)[i % 5] ?? "allow",
      AGENT_NAMES[i % 3]?.id ?? "agt_inbox",
      ["gmail-work", "github", "calendar"][i % 3] ?? "gmail-work",
      "email.label",
      "gmail_label",
    ),
  ),
];

const CHANGE_DIFF =
  "--- rules/dana.yaml\n+++ rules/dana.yaml\n@@\n   - name: label-allow\n+  - name: vendor-sends-ask\n+    when: { action: email.send, to_domain: vendor.com }\n+    then: ask\n";

const history = (
  state: string,
  label: string,
  changes: Parameters<typeof ruleHistoryPage>[0]["changes"],
) =>
  pageStory("rule-history", state, label, "Rule history", "rule-history", () =>
    ruleHistoryPage({ changes, now: NOW, everyone: true }),
  );

const rulesEditor = (
  state: string,
  label: string,
  props: Partial<Parameters<typeof rulesEditorPage>[0]>,
): Story =>
  pageStory("rules", state, label, "Rules", "rules", () =>
    rulesEditorPage({
      file: rulesFile(RULES_TEXT),
      preview: null,
      problem: null,
      saved: null,
      csrfToken: "csrf_preview",
      ...props,
    }),
  );

export const ACTIVITY_STORIES: readonly Story[] = [
  // Activity
  activity("busy", "Today, yesterday and older, every kind of decision", ACTIVITY_ROWS),
  {
    ...activity("busy", "", ACTIVITY_ROWS),
    state: "with-waiting",
    label: "Three things wait: the banner on a page that doesn't list them",
    waiting: 3,
  },
  activity("filtered-empty", "A filter with no matches", [], {
    agent: "agt_ci",
    kind: "would_ask",
  }),
  activity("empty", "No calls yet", []),
  activity(
    "long",
    "A long agent name, account, rule and reason, and a hundred rows",
    LONG_ROWS,
    { agent: LONG_AGENT.id, account: LONG_ACCOUNT, kind: "deny" },
    {
      agents: [...AGENT_NAMES, LONG_AGENT],
      accounts: ["gmail-work", "github", "calendar", LONG_ACCOUNT],
      nextBefore: 1,
      hidden: 8,
    },
  ),
  activity(
    "older",
    "An older page: Newer goes back",
    ACTIVITY_ROWS,
    {},
    {
      paged: true,
      nextBefore: null,
    },
  ),
  activity("member", "A member: no audit log download", ACTIVITY_ROWS, {}, { canExport: false }),

  rulesEditor("loaded", "Rules load: three rules and a hide entry", {
    hidden: {
      file: "rules/alice.yaml",
      orgFile: "org-rules.yaml",
      byEntry: [
        { file: "", key: "unjudged", count: 1 },
        { file: "rules/alice.yaml", key: FAMILY_KEY, count: 5 },
        { file: "org-rules.yaml", key: "org1", count: 2 },
      ],
    },
  }),
  rulesEditor("problems", "The file has problems: last good rules still decide", {
    file: rulesFile(BROKEN_RULES_TEXT),
  }),
  rulesEditor("empty", "No rules yet: every call is refused", {
    file: rulesFile(EMPTY_RULES_TEXT),
  }),
  rulesEditor("preview", "Before you save: a decision changed, with the diff", {
    preview: decisionPreview(),
  }),
  rulesEditor("saved", "Saved and in use", { saved: "live" }),
  rulesEditor("saved-pending", "Saved, but another rules file keeps it from loading", {
    saved: "pending",
  }),
  rulesEditor("unavailable", "heel can't edit rules files from here", { file: null }),
  history("busy", "Changes from a proposal, the web and outside heel", [
    {
      id: "rc_1",
      file: "rules/dana.yaml",
      at: ago(2 * 3_600_000),
      source: "proposal",
      agent: "inbox-bot",
      origin: "agent",
      proposalId: "prp_1",
      requestId: null,
      decidedBy: "dana",
      diff: CHANGE_DIFF,
    },
    {
      id: "rc_2",
      file: "rules/dana.yaml",
      at: ago(DAY),
      source: "web",
      agent: null,
      origin: null,
      proposalId: null,
      requestId: null,
      decidedBy: "dana",
      diff: CHANGE_DIFF,
    },
    {
      id: "rc_3",
      file: "rules/org.yaml",
      at: ago(3 * DAY),
      source: "outside",
      agent: null,
      origin: null,
      proposalId: null,
      requestId: null,
      decidedBy: null,
      diff: CHANGE_DIFF,
    },
  ]),
  history("empty", "No changes yet", []),
];
