/**
 * What each built-in tool's call carries for rules, for the service tables in
 * docs/rules-reference.md. What a tool's `prepare` derives (its action and
 * the fields rules see) is only known when a call runs, so it is written
 * here, once per tool, and rendering fails when a tool is added or removed
 * without updating it.
 */
import type { Tool } from "@modelcontextprotocol/server";
import { GOOGLE_CALENDAR_TOOLS } from "../../src/definitions/calendar/google.ts";
import { GITHUB_TOOLS } from "../../src/definitions/github/definition.ts";
import { GMAIL_TOOLS } from "../../src/definitions/gmail/definition.ts";
import { LINEAR_TOOLS } from "../../src/definitions/linear/definition.ts";
import { NOTION_TOOLS } from "../../src/definitions/notion/definition.ts";
import { OUTLOOK_TOOLS } from "../../src/definitions/outlook/definition.ts";
import { SLACK_TOOLS } from "../../src/definitions/slack/definition.ts";
import { STRIPE_TOOLS } from "../../src/definitions/stripe/definition.ts";

/** What one tool's call carries for rules, besides account, provider, agent, tool and args. */
export interface ToolFacts {
  /** The action, or how it is chosen; empty for a read with no action. */
  action: string;
  /** Other match keys the call sets. */
  sees: string;
}

export interface Service {
  title: string;
  provider: string;
  tools: readonly Tool[];
  facts: Readonly<Record<string, ToolFacts>>;
  /** One line under the table. */
  note?: string;
}

const none: ToolFacts = { action: "", sees: "" };
const mailRead = none;

const recipients = "`recipients`";
const mailSend = { action: "`email.send`", sees: recipients };
const draft = { action: "`email.draft`", sees: recipients };

const COMMON_MAIL: Readonly<Record<string, ToolFacts>> = {
  search: mailRead,
  get_message: mailRead,
  get_thread: mailRead,
  list_send_as: mailRead,
  send: mailSend,
  reply: { action: "`email.send`", sees: `${recipients}, \`all_in_thread\`` },
  reply_all: { action: "`email.send`", sees: `${recipients}, \`all_in_thread\`` },
  forward: { action: "`email.send`", sees: `${recipients}, \`all_in_thread\`` },
  create_draft: draft,
  update_draft: draft,
  delete_draft: { action: "`email.draft`", sees: "" },
  send_draft: { action: "`email.send`", sees: `${recipients}, \`all_in_thread\`` },
};

const items = "`items` (messages)";
const filter: ToolFacts = {
  action: "`email.filter`; `email.send` when it forwards",
  sees: "when it forwards: `recipients` (the forward address), and persistence",
};

const calendarRead = { action: "`calendar.read`", sees: "`calendar`" };
const calendarList = { action: "`calendar.read`", sees: "" };

const githubRead = { action: "`github.read`", sees: "`repo`" };
const githubWrite = (action: string): ToolFacts => ({ action: `\`${action}\``, sees: "`repo`" });

const slackFields = "`channel`, `external`";
const linearFields = "`team`, `project`";
const notionParent = "`parent`";

export const SERVICES: readonly Service[] = [
  {
    title: "Gmail",
    provider: "gmail",
    tools: GMAIL_TOOLS,
    facts: {
      ...COMMON_MAIL,
      list_labels: mailRead,
      archive: { action: "`email.remove`", sees: items },
      trash: { action: "`email.remove`", sees: items },
      trash_thread: { action: "`email.remove`", sees: "`items` (messages in the thread)" },
      modify_labels: {
        action: "`email.remove` when it adds TRASH or SPAM or removes INBOX, else `email.label`",
        sees: items,
      },
      list_filters: mailRead,
      create_filter: filter,
    },
  },
  {
    title: "Outlook",
    provider: "outlook",
    tools: OUTLOOK_TOOLS,
    facts: {
      ...COMMON_MAIL,
      list_folders: mailRead,
      list_rules: mailRead,
      trash: { action: "`email.remove`", sees: items },
      archive: { action: "`email.remove`", sees: items },
      move: {
        action:
          "`email.remove` into Deleted Items, Junk, Archive, Recoverable Items, a folder inside them, or a hidden folder; else `email.label`. Moves into Sent Items, Drafts or Outbox are refused.",
        sees: items,
      },
      delete: { action: "`email.remove`", sees: items },
      set_categories: { action: "`email.label`", sees: items },
      create_rule: filter,
      list_calendars: calendarList,
      list_events: calendarRead,
      get_event: calendarList,
      create_event: {
        action: "`calendar.event.create`",
        sees: "`recipients` (attendees), `calendar`",
      },
      update_event: {
        action: "`calendar.event.update`",
        sees: "`recipients` (old and new attendees)",
      },
      delete_event: { action: "`calendar.event.delete`", sees: "`recipients` (attendees)" },
    },
    note: "Outlook's `calendar` is the calendar id, or the mailbox's address for `default`.",
  },
  {
    title: "Google Calendar",
    provider: "google-calendar",
    tools: GOOGLE_CALENDAR_TOOLS,
    facts: {
      list_calendars: calendarList,
      list_events: calendarRead,
      get_event: calendarRead,
      create_event: {
        action: "`calendar.event.create`",
        sees: "`recipients` (attendees), `calendar`",
      },
      update_event: {
        action: "`calendar.event.update`",
        sees: "`recipients` (old and new attendees), `calendar`",
      },
      delete_event: {
        action: "`calendar.event.delete`",
        sees: "`recipients` (attendees), `calendar`",
      },
    },
    note: "`calendar` is the calendar id in lower case, or the account's address for `primary`.",
  },
  {
    title: "GitHub",
    provider: "github",
    tools: GITHUB_TOOLS,
    facts: {
      list_pull_requests: githubRead,
      get_pull_request: githubRead,
      list_pull_request_files: githubRead,
      list_issues: githubRead,
      get_issue: githubRead,
      get_file_contents: githubRead,
      list_check_runs: githubRead,
      create_issue: githubWrite("github.issue.create"),
      update_issue: githubWrite("github.issue.update"),
      add_comment: githubWrite("github.comment"),
      create_pull_request: githubWrite("github.pr.create"),
      update_pull_request: githubWrite("github.pr.update"),
      merge_pull_request: {
        action:
          "`github.merge`; `github.workflow.merge` when the PR changes `.github/workflows/` or `.github/actions/`",
        sees: "`repo`, `args.base` (base branch), `checks`; persistence for `github.workflow.merge`",
      },
      put_file: {
        action:
          "`github.push`; `github.workflow.push` for `.github/workflows/` or `.github/actions/`",
        sees: "`repo`, `args.branch`, `args.path`; persistence for `github.workflow.push`",
      },
    },
    note: "`repo` is `owner/name` in lower case. A request to `/http/<account>/...` for a REST path no tool covers becomes the unlisted tool `github_api`: action `github.api`, kind `write`, persistence, and no `repo`.",
  },
  {
    title: "Slack",
    provider: "slack",
    tools: SLACK_TOOLS,
    facts: {
      list_channels: { action: "`slack.read`", sees: "" },
      read_channel: { action: "`slack.read`", sees: slackFields },
      read_thread: { action: "`slack.read`", sees: slackFields },
      post_message: { action: "`slack.post`", sees: slackFields },
      update_message: { action: "`slack.update`", sees: slackFields },
      delete_message: { action: "`slack.delete`", sees: slackFields },
      schedule_message: { action: "`slack.schedule`", sees: `${slackFields}; persistence` },
    },
    note: "`external` is true for Slack Connect channels, DMs and group DMs.",
  },
  {
    title: "Linear",
    provider: "linear",
    tools: LINEAR_TOOLS,
    facts: {
      list_issues: { action: "`linear.read`", sees: "`team`" },
      get_issue: { action: "`linear.read`", sees: linearFields },
      create_issue: { action: "`linear.issue.create`", sees: linearFields },
      update_issue: { action: "`linear.issue.update`", sees: linearFields },
      delete_issue: {
        action: "`linear.issue.delete`",
        sees: `${linearFields}, \`items\` (the issue and its sub-issues)`,
      },
      add_comment: { action: "`linear.comment`", sees: linearFields },
    },
    note: "`team` is the team key (`ENG`); `project` is the project's UUID.",
  },
  {
    title: "Notion",
    provider: "notion",
    tools: NOTION_TOOLS,
    facts: {
      search: { action: "`notion.read`", sees: "" },
      get_page: { action: "`notion.read`", sees: notionParent },
      read_page: { action: "`notion.read`", sees: notionParent },
      create_page: { action: "`notion.page.create`", sees: notionParent },
      append_paragraphs: { action: "`notion.page.update`", sees: notionParent },
      trash_page: { action: "`notion.page.delete`", sees: notionParent },
    },
    note: "`parent` is the page or database id the page sits directly under, or `workspace`.",
  },
  {
    title: "Stripe",
    provider: "stripe",
    tools: STRIPE_TOOLS,
    facts: {
      list_payments: { action: "`stripe.read`", sees: "`customer`" },
      get_customer: { action: "`stripe.read`", sees: "`customer`" },
      refund: { action: "`stripe.refund`", sees: "`amount`, `currency`, `customer`" },
      create_payment: {
        action: "`stripe.payment.create`",
        sees: "`amount`, `currency`, `customer`",
      },
      update_customer: {
        action: "`stripe.customer.update`",
        sees: "`customer`, `recipients` (a new email)",
      },
      set_subscription_cancellation: {
        action: "`stripe.subscription.update`",
        sees: "`customer`, `currency`",
      },
    },
    note: "`amount` is in the currency's smallest unit (cents for `usd`).",
  },
];
