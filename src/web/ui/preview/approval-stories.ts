import { html } from "../html.ts";
import type { Viewer } from "../layout.ts";
import { pendingList } from "../pending-list.ts";
import { proposalCards } from "../proposal-cards.ts";
import { proposalPage } from "../proposals.ts";
import { requestCards } from "../request-cards.ts";
import { requestPage } from "../requests.ts";
import {
  APPLIED_PROPOSAL,
  CONNECTED_ELSEWHERE_REQUEST,
  CONNECTED_REQUEST,
  GITHUB_REQUEST,
  LONG_REASON,
  LONG_REASON_CONNECTION,
  MCP_REQUEST,
  PROPOSAL,
  PROPOSAL_CARDS,
  REJECTED_REQUEST,
  REQUEST_CARDS,
  SIGN_IN_REQUEST,
  STRESS_MCP_REQUEST,
  STRESS_PROPOSAL,
  STRESS_REQUEST,
  TAKEN_REQUEST,
} from "./approval-fixtures.ts";
import { PENDING_REQUEST } from "./call-fixtures.ts";
import { approval } from "./call-stories.ts";
import { NOW, PENDING_ROWS } from "./fixtures.ts";
import { RENAME_CARD } from "./rename-stories.ts";

import { IPHONE_PORTRAIT, pageStory, type Story } from "./story.ts";

// ── Approval pages: one shell for calls, connections and rule changes ───────

const OWNER: Viewer = { name: "michael", role: "admin", csrfToken: "preview" };

const connection = (
  state: string,
  label: string,
  props: Parameters<typeof requestPage>[0],
): Story =>
  pageStory(
    "connection-request",
    state,
    label,
    "Connection request",
    "approvals",
    () => requestPage(props),
    OWNER,
  );

const ruleChange = (
  state: string,
  label: string,
  props: Parameters<typeof proposalPage>[0],
): Story =>
  pageStory(
    "rule-proposal",
    state,
    label,
    "Rule change",
    "approvals",
    () => proposalPage(props),
    OWNER,
  );

/** Writes an error into the action bar's status line, as a failed passkey decision does. */
const barError = (message: string): string => `
(() => {
  const slot = document.querySelector(".ap-bar [data-heel-bar-status]");
  if (slot) { slot.textContent = ${JSON.stringify(message)}; slot.dataset.tone = "error"; }
})();
`;

export const APPROVAL_STORIES: readonly Story[] = [
  // A call in the installed app: the pinned bar clears the home indicator.
  {
    ...approval(
      "installed-phone",
      "The installed app on a phone with a home indicator (insets 47 top, 34 bottom)",
      { ok: true, request: PENDING_REQUEST },
    ),
    safeArea: IPHONE_PORTRAIT,
  },

  // Connection requests
  connection("pending", "A: GitHub key, bar pinned on phones, actions grouped by outcome", {
    ...GITHUB_REQUEST,
    dock: "pinned",
  }),
  connection("pending-b", "B: GitHub key, bar inline, one list of actions", {
    ...GITHUB_REQUEST,
    dock: "inline",
    coverageLayout: "list",
  }),
  connection("mcp", "An MCP server: no definition, so every call asks", {
    ...MCP_REQUEST,
    dock: "pinned",
  }),
  connection("stress", "64-character alias, long agent name, long rule name", {
    ...STRESS_REQUEST,
    dock: "pinned",
  }),
  connection("stress-mcp", "64-character alias and a long MCP URL", {
    ...STRESS_MCP_REQUEST,
    dock: "pinned",
  }),
  connection("taken", "The name is taken: only Reject", { ...TAKEN_REQUEST, dock: "pinned" }),
  connection("long-reason", "The agent's reason runs over 40 words: shown in full", {
    ...LONG_REASON_CONNECTION,
    dock: "pinned",
  }),
  {
    ...connection("key-rejected", "The service refused the key: the error under the bar, in full", {
      ...GITHUB_REQUEST,
      dock: "pinned",
    }),
    script: barError(
      "GitHub rejected this key (wrong, expired or revoked), so heel didn't connect it. Check you copied all of it, or make a new one. Nothing changed.",
    ),
  },
  connection("connected", "After approving: the confirmation", CONNECTED_REQUEST),
  connection("connected-sign-in", "After approving a sign-in service", SIGN_IN_REQUEST),
  connection("rejected", "Rejected", REJECTED_REQUEST),
  connection("connected-elsewhere", "Connected another way", CONNECTED_ELSEWHERE_REQUEST),

  // Rule changes
  ruleChange("pending", "A: one rule, bar pinned on phones", { ...PROPOSAL, dock: "pinned" }),
  ruleChange("pending-b", "B: one rule, bar inline", { ...PROPOSAL, dock: "inline" }),
  ruleChange("stress", "Long agent, file and rule names", { ...STRESS_PROPOSAL, dock: "pinned" }),
  ruleChange("setup", "Setup's rules: three rules, each with the agent's why beside it", {
    ...PROPOSAL,
    reason: null,
    rules: [
      {
        yaml: "name: read-github\nmatch: { account: github, kind: read }\nthen: allow",
        words: "inbox-bot may read anything on github without asking.",
        why: "I read issues and PRs all day; asking for each would bury you.",
      },
      {
        yaml: "name: no-merge\nmatch: { account: github, tool: merge_pull_request }\nthen: deny",
        words: "inbox-bot may never merge a pull request on github.",
        why: "You merge. I should never be able to.",
      },
      {
        yaml: "name: ask-the-rest\nmatch: { account: github }\nthen: ask",
        words: "inbox-bot must ask you before anything else on github.",
        why: "Comments and new issues are public, so you see each one first.",
      },
    ],
    dock: "pinned",
  }),
  ruleChange("tool-name", "A rule naming an MCP tool by its Python name: warned, still addable", {
    ...PROPOSAL,
    rules: [
      {
        yaml: "name: railway-reads\nmatch: { account: railway, tool: list_all_projects_in_the_current_workspace_with_their_services }\nthen: allow",
        words:
          "inbox-bot may call list_all_projects_in_the_current_workspace_with_their_services on railway without asking.",
        why: "I check deploys before each release.",
        problem:
          'railway has no tool "list_all_projects_in_the_current_workspace_with_their_services", so this rule never matches. Did you mean "list-all-projects-in-the-current-workspace-with-their-services"?',
      },
    ],
    dock: "pinned",
  }),
  ruleChange("applied", "After adding", APPLIED_PROPOSAL),
  ruleChange("long-reason", "The agent's reason runs over 40 words: shown in full", {
    ...PROPOSAL,
    reason: LONG_REASON,
    dock: "pinned",
  }),

  // The Approvals list with every kind waiting
  pageStory(
    "approvals-inbox",
    "cards",
    "Calls, rule changes and agent requests; each row is one click target",
    "Approvals",
    "approvals",
    () =>
      html`${pendingList({ now: NOW, load: { ok: true, rows: PENDING_ROWS } })}
      ${proposalCards(PROPOSAL_CARDS, NOW)} ${requestCards([...REQUEST_CARDS, RENAME_CARD], NOW)}`,
    OWNER,
  ),
];
