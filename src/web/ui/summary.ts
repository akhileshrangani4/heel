import { plural } from "./format.ts";
import { groupByDomain, homeDomain } from "./mail-domains.ts";

/**
 * What a request does, in plain words, for the approval page. Pure:
 * everything comes from the stored call heel will run, never from what the
 * agent said about it, so the sentence can't be talked into saying something
 * the call doesn't do.
 *
 * Folding a list never hides an outlier: recipients are grouped by domain,
 * every domain is named, and the full addresses stay on the page (I-57).
 */

/** The rendered email view shown for `email.send`. */
export interface EmailPreview {
  from: string;
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
  subject: string;
  /** Shown as text. An HTML body is shown as its source, never rendered. */
  body: string;
  bodyFormat: "text" | "html";
  /** Listed by name, type and size, never inlined. */
  attachments: readonly { name: string; type: string; size: number }[];
  /** A forward's original message, as heel read it, when the call forwards one. */
  forwarded?: { text: string; attachments: readonly string[] } | undefined;
}

/** A pull request merge, as the GitHub definition normalizes it. */
export interface MergePreview {
  repo: string;
  number: number;
  /** The base branch the merge lands on, when heel looked it up. */
  base: string | null;
  method: string | null;
  /** The head commit the merge is pinned to. */
  sha: string | null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function strings(value: unknown): string[] | null {
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
  return null;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value === "string") return value;
  return null;
}

/**
 * The email view of a built-in mail send (Gmail or Outlook: send, reply,
 * reply-all, forward), read from the normalized arguments. Null for any
 * other shape, so the page falls back to the generic view instead of guessing.
 */
export function emailPreviewFrom(action: string | null, args: unknown): EmailPreview | null {
  if (action !== "email.send" || !isRecord(args)) return null;
  const to = strings(args["to"]);
  const cc = strings(args["cc"] ?? []);
  const bcc = strings(args["bcc"] ?? []);
  const { from, subject, body, html } = args;
  if (to === null || cc === null || bcc === null) return null;
  if (typeof from !== "string" || typeof subject !== "string" || typeof body !== "string") {
    return null;
  }
  return {
    from,
    to,
    cc,
    bcc,
    subject,
    ...bodyOf(body, html),
    attachments: [],
    forwarded: forwardedOf(args),
  };
}

/** A message with only an HTML part shows that HTML as source; any other shows its text. */
function bodyOf(text: string, html: unknown): Pick<EmailPreview, "body" | "bodyFormat"> {
  if (text === "" && typeof html === "string" && html !== "") {
    return { body: html, bodyFormat: "html" };
  }
  return { body: text, bodyFormat: "text" };
}

function forwardedOf(args: Record<string, unknown>): EmailPreview["forwarded"] {
  const text = args["forwarded_text"];
  if (typeof text !== "string") return undefined;
  return { text, attachments: strings(args["forwarded_attachments"]) ?? [] };
}

/**
 * The email view for the request page: a send, or a draft the call saves
 * (`email.draft` with a full message: create_draft, update_draft). A draft
 * reads as the email it holds; the page says it isn't sent. The list keeps
 * `emailPreviewFrom`, so its sentences don't change.
 */
export function mailPreviewFrom(action: string | null, args: unknown): EmailPreview | null {
  if (action === "email.draft") return emailPreviewFrom("email.send", args);
  return emailPreviewFrom(action, args);
}

/** The merge view of a GitHub merge, read from the normalized arguments. */
export function mergePreviewFrom(action: string | null, args: unknown): MergePreview | null {
  if ((action !== "github.merge" && action !== "github.workflow.merge") || !isRecord(args)) {
    return null;
  }
  const { repo, number, base, method, sha } = args;
  if (typeof repo !== "string" || typeof number !== "number") return null;
  return {
    repo,
    number,
    base: stringOrNull(base),
    method: stringOrNull(method),
    sha: stringOrNull(sha),
  };
}

/** What an action does, as a verb phrase: `send an email`, `merge a pull request`. */
export const ACTION_PHRASES: Readonly<Record<string, string>> = {
  "email.send": "send an email",
  "email.draft": "save an email draft",
  "email.remove": "delete email",
  "email.label": "label email",
  "email.filter": "change an email filter",
  "github.merge": "merge a pull request",
  "github.workflow.merge": "merge a pull request that changes a workflow",
  "github.push": "push to a GitHub repository",
  "github.workflow.push": "push a workflow change",
  "github.pr.create": "open a pull request",
  "github.pr.update": "update a pull request",
  "github.issue.create": "open a GitHub issue",
  "github.issue.update": "update a GitHub issue",
  "github.comment": "comment on GitHub",
  "github.api": "call the GitHub API",
  "calendar.event.create": "create a calendar event",
  "calendar.event.update": "change a calendar event",
  "calendar.event.delete": "delete a calendar event",
  "slack.post": "post in Slack",
  "slack.schedule": "schedule a Slack message",
  "slack.update": "edit a Slack message",
  "slack.delete": "delete a Slack message",
  "linear.issue.create": "create a Linear issue",
  "linear.issue.update": "update a Linear issue",
  "linear.issue.delete": "delete a Linear issue",
  "linear.comment": "comment in Linear",
  "notion.page.create": "create a Notion page",
  "notion.page.update": "change a Notion page",
  "notion.page.delete": "delete a Notion page",
  "stripe.payment.create": "create a Stripe payment",
  "stripe.refund": "refund a Stripe payment",
  "stripe.customer.update": "update a Stripe customer",
  "stripe.subscription.update": "change a Stripe subscription",
};

/** `create_issue` → `create issue`; `pr merge` stays as it is. */
export function toolPhrase(tool: string): string {
  return tool.replace(/[_-]+/g, " ").trim();
}

export function actionPhrase(action: string | null, tool: string): string {
  if (action !== null && ACTION_PHRASES[action] !== undefined) return ACTION_PHRASES[action];
  return `run ${toolPhrase(tool)}`;
}

/** `bob@vendor.com`, `bob@vendor.com and 1 other`, `40 people at vendor.com and 2 others`. */
export function recipientPhrase(email: EmailPreview): string {
  const everyone = [...new Set([...email.to, ...email.cc, ...email.bcc])];
  if (everyone.length === 0) return "nobody";
  if (everyone.length === 1) return everyone[0] ?? "";
  const groups = groupByDomain(everyone, homeDomain(email.from));
  const first = email.to[0] ?? everyone[0] ?? "";
  const others = everyone.length - 1;
  const rest = plural(others, "other");
  if (groups.length === 1) return `${first} and ${rest} at ${groups[0]?.domain ?? ""}`;
  return `${first} and ${rest} at ${groups.length} domains`;
}

/**
 * The pieces of the headline, so the page can mark the action and where it
 * lands: `<agent> wants to <action> <preposition> <place><rest>`.
 */
export interface Headline {
  agent: string;
  action: string;
  preposition: "from" | "on";
  place: string;
  /** After the place: ` to bob@vendor.com and 40 others…`, ` into main`, or empty. */
  rest: string;
}

export function headline(input: {
  agent: string;
  action: string | null;
  tool: string;
  account: string;
  email: EmailPreview | null;
  merge: MergePreview | null;
  http?: HttpPreview | null;
}): Headline {
  const { agent, email, merge } = input;
  const http = input.http ?? null;
  if (email !== null) {
    return {
      agent,
      action: actionPhrase(input.action, input.tool),
      preposition: "from",
      place: input.account,
      rest: ` to ${recipientPhrase(email)}`,
    };
  }
  if (merge !== null) {
    return {
      agent,
      action: `merge pull request #${merge.number}`,
      preposition: "on",
      place: merge.repo,
      rest: intoBase(merge.base),
    };
  }
  return {
    agent,
    action: callPhrase(input.action, input.tool, http),
    preposition: "on",
    place: input.account,
    rest: "",
  };
}

function intoBase(base: string | null): string {
  if (base === null) return "";
  return ` into ${base}`;
}

/** An HTTP call heel has no words for reads as its method and path. */
function callPhrase(action: string | null, tool: string, http: HttpPreview | null): string {
  const known = action !== null && ACTION_PHRASES[action] !== undefined;
  if (http === null || known) return actionPhrase(action, tool);
  if (action === null) return `call ${http.method} ${http.path}`;
  return `call ${http.method} ${http.path} (${action})`;
}

/**
 * A value cut in the middle to fit a headline: `michael.ma…@gmail.com`. Only
 * for the one-line title; the full value is always in the content below it
 * and in the full arguments (I-57).
 */
export function middle(value: string, head = 12, tail = 8): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(value.length - tail)}`;
}

/**
 * Display names for MCP clients people are likely to use (as they name
 * themselves in `initialize`); anything else shows as it named itself.
 */
const KNOWN: Readonly<Record<string, string>> = {
  "claude-code": "Claude Code",
  "claude-ai": "Claude",
  "codex-mcp-client": "Codex",
  codex: "Codex",
  cursor: "Cursor",
  "cursor-vscode": "Cursor",
  "Visual Studio Code": "VS Code",
  windsurf: "Windsurf",
  "gemini-cli-mcp-client": "Gemini CLI",
  zed: "Zed",
  t3code: "T3 Code",
};

export function clientLabel(name: string): string {
  return KNOWN[name] ?? name;
}

/** An HTTP proxy request, as the approver reads it. */
export interface HttpPreview {
  method: string;
  path: string;
  query: Readonly<Record<string, string | string[]>>;
  /** The body as rules saw it: pretty JSON, form fields, UTF-8 text, or a note about bytes. */
  body:
    | { kind: "none" }
    | { kind: "json"; text: string }
    | { kind: "text"; text: string; contentType: string }
    | { kind: "bytes"; size: number; contentType: string };
}

/**
 * The readable view of an HTTP proxy call. The stored arguments carry the
 * body base64-encoded, exactly as it's sent; this decodes it so the approver
 * reads what will be written, not an opaque string.
 */
export function httpPreviewFrom(call: {
  surface: string;
  args: unknown;
  http?: { method: string; path: string; query: Record<string, string | string[]>; body?: unknown };
}): HttpPreview | null {
  if (call.surface !== "http" || call.http === undefined || !isRecord(call.args)) return null;
  const { method, path, query } = call.http;
  const raw = call.args["body"];
  const contentType = stringOrNull(call.args["contentType"]) ?? "unknown";
  let body: HttpPreview["body"] = { kind: "none" };
  if (call.http.body !== undefined) {
    body = { kind: "json", text: JSON.stringify(call.http.body, null, 2) ?? "" };
  } else if (typeof raw === "string") {
    const bytes = Buffer.from(raw, "base64");
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      body = { kind: "text", text, contentType };
    } catch {
      body = { kind: "bytes", size: bytes.length, contentType };
    }
  }
  return { method, path, query, body };
}
