import { lineDiff } from "../../../drafting/draft.ts";
import { ruleYaml } from "../../../proposals/preview.ts";
import type { AccountScope } from "../../../requests/coverage.ts";
import type { Viewer } from "../layout.ts";
import type { WithRulesProps } from "../request-rules.ts";
import { requestPage } from "../requests.ts";
import { ruleInWords } from "../rule-words.ts";
import { covered, GITHUB_REQUEST, STARTER } from "./approval-fixtures.ts";
import { NOW } from "./fixtures.ts";
import { pageStory, type Story } from "./story.ts";

/**
 * A connection request with the agent's rule proposal that names it (#257):
 * one page, one passkey. The rules are the ones setup proposes for GitHub
 * and Gmail, so one names this account and one names another.
 */

const OWNER: Viewer = { name: "michael", role: "admin", csrfToken: "preview" };

const NO_MERGE = {
  name: "no-merge",
  match: { account: "github", tool: "merge_pull_request" },
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  then: "deny",
};
const MAIL_SENDS = {
  name: "mail-sends-ask",
  match: { account: "personal", action: "email.send" },
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  then: "ask",
};
const PR_COMMENTS = {
  name: "pr-comments-run",
  match: { account: "github", tool: "add_issue_comment" },
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  then: "allow",
};

/** The starter rules with the proposal on top, as heel would write them. */
const AFTER = `rules:
  # Proposed by claude-code-heel: You merge PRs yourself.
  - name: no-merge
    match: { account: github, tool: merge_pull_request }
    then: deny
  # Proposed by claude-code-heel: Comments on PRs are how I report what I found.
  - name: pr-comments-run
    match: { account: github, tool: add_issue_comment }
    then: allow
  # Proposed by claude-code-heel: Mail goes out in your name, so you see each one first.
  - name: mail-sends-ask
    match: { account: personal, action: email.send }
    then: ask
${STARTER.replace("rules:\n", "")}`;

const rule = (r: Record<string, unknown>, scope: AccountScope, position: number) => ({
  yaml: ruleYaml(r),
  words: ruleInWords(r),
  scope,
  position,
});

const WITH_RULES: WithRulesProps = {
  proposalId: "rp_01JD8Q4W9ZK3M2N5P7R8S0T1V3",
  reason: "So I can review PRs without merging them.",
  file: "rules/michael.yaml",
  rules: [rule(NO_MERGE, "this", 1), rule(PR_COMMENTS, "this", 2), rule(MAIL_SENDS, "other", 3)],
  hide: [],
  workdirs: [],
  expiresAt: new Date(NOW.getTime() + 7 * 24 * 3_600_000),
  effect: {
    ok: true,
    sha: "9c1e5a7f3b2d4e6a8c0b1d3f5e7a9c2b",
    diff: lineDiff(STARTER, AFTER),
    coverage: covered(AFTER, "claude-code-heel", { provider: "github", alias: "github" }),
  },
};

const ISSUES_ASK = {
  name: "issues-ask",
  match: { provider: "github", tool: "create_issue" },
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  then: "ask",
};
const EVERYTHING = {
  name: "everything",
  match: {},
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  then: "allow",
};

/** A proposal with a rule for every group: this account, all GitHub, all accounts, another. */
const AFTER_GROUPS = `rules:
  - name: no-merge
    match: { account: github, tool: merge_pull_request }
    then: deny
  - name: issues-ask
    match: { provider: github, tool: create_issue }
    then: ask
  - name: everything
    match: {}
    then: allow
  - name: mail-sends-ask
    match: { account: personal, action: email.send }
    then: ask
${STARTER.replace("rules:\n", "")}`;

const WITH_GROUPS: WithRulesProps = {
  ...WITH_RULES,
  rules: [
    rule(NO_MERGE, "this", 1),
    rule(ISSUES_ASK, "provider", 2),
    rule(EVERYTHING, "every", 3),
    rule(MAIL_SENDS, "other", 4),
  ],
  effect: {
    ok: true,
    sha: "4b7d1e9a2c5f8e3b6a0d4c7f1e2b5a8d",
    diff: lineDiff(STARTER, AFTER_GROUPS),
    coverage: covered(AFTER_GROUPS, "claude-code-heel", { provider: "github", alias: "github" }),
  },
};

const story = (state: string, label: string, props: Parameters<typeof requestPage>[0]) =>
  pageStory(
    "connection-request",
    state,
    label,
    "Connection request",
    "approvals",
    () => requestPage(props),
    OWNER,
  );

/** Writes an error into the action bar's status line, as a refused passkey decision does. */
const barError = (message: string): string => `
(() => {
  const slot = document.querySelector(".ap-bar [data-heel-bar-status]");
  if (slot) { slot.textContent = ${JSON.stringify(message)}; slot.dataset.tone = "error"; }
})();
`;

const PENDING = { ...GITHUB_REQUEST, dock: "pinned" as const, withRules: WITH_RULES };

export const WITH_RULES_STORIES: readonly Story[] = [
  story("with-rules", "With the rules it proposed: one passkey connects and adds them", PENDING),
  story("with-rules-groups", "Rules for this account, every account and another account", {
    ...PENDING,
    withRules: WITH_GROUPS,
  }),
  {
    ...story(
      "with-rules-replaced",
      "Refused: the agent replaced its rules after the page opened",
      PENDING,
    ),
    script: barError("The agent replaced these rules. Reload to see the new ones."),
  },
  {
    ...story("with-rules-changed", "Refused: the request changed after the page opened", PENDING),
    script: barError("This request changed. Reload the page."),
  },
  story("with-rules-added", "Connected with its rules: they're active now", {
    ...GITHUB_REQUEST,
    status: "approved",
    decision: { by: "michael", at: NOW },
    outcome: "approved",
    coverage: covered(AFTER, "claude-code-heel", { provider: "github", alias: "github" }),
    activeRules: {
      proposalId: WITH_RULES.proposalId,
      count: 2,
      total: 3,
      at: NOW,
      withRequest: GITHUB_REQUEST.id,
      here: true,
    },
  }),
  story("rules-already-added", "A later connection: its rules were added with another one", {
    ...GITHUB_REQUEST,
    id: "req_01JD8Q5GMAIL0000000000002",
    service: "Gmail",
    provider: "gmail",
    alias: "personal",
    key: null,
    coverage: covered(AFTER, "claude-code-heel", { provider: "gmail", alias: "personal" }),
    activeRules: {
      proposalId: WITH_RULES.proposalId,
      count: 1,
      total: 3,
      at: NOW,
      withRequest: GITHUB_REQUEST.id,
      here: false,
    },
  }),
];
