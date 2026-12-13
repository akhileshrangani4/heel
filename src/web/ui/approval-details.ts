import type { HintTone } from "../../core/hints.ts";
import type { ApprovalOrigin, ApprovalStatus } from "../../store/approvals.ts";
import { row } from "./approval-content.ts";
import { CHEV, type Folds, fold } from "./approval-fold.ts";
import type { ApprovalRequestView } from "./approval-request.ts";
import { ruleWords } from "./approval-words.ts";
import { formatRelative, formatRule, plural, relativeLabel, sentenceCase } from "./format.ts";
import { type Html, html } from "./html.ts";
import { badge, type Tone, time } from "./layout.ts";
import { actionPhrase, clientLabel } from "./summary.ts";

/** How the agent reached heel, for Technical: the MCP client it named, or the surface. */
function viaText(request: ApprovalRequestView): string {
  if (request.client !== null) return `${clientLabel(request.client)}, as it named itself`;
  if (request.surface === "cli") return "heel run";
  if (request.surface === "http") return "The HTTP proxy";
  return "Unknown";
}

function countsText(request: ApprovalRequestView): string {
  return [
    `${plural(request.items, "item")} in this call`,
    ...request.counts.map(
      (w) => `${plural(w.total, "item")} this ${w.per}, with this call (rule asks over ${w.over})`,
    ),
  ].join("; ");
}

export const HINT_TONE: Record<HintTone, Tone> = { warn: "warn", note: "info", ok: "ok" };
export const HINT_LABEL: Record<HintTone, string> = { warn: "Check", note: "Note", ok: "OK" };

/** Approval adapters' advice. Shown as advice: the person still decides. */
function hintsView(request: ApprovalRequestView): Html | "" {
  if (request.hints.length === 0) return "";
  const id = `hints-${request.id}`;
  return html`<section class="ap-hints" aria-labelledby="${id}">
    <h3 id="${id}" class="ap-sub">Hints</h3>
    <p class="muted ap-note">Advice from ${request.hints.map((h) => h.adapter).join(", ")}. You decide.</p>
    ${request.hints.map(adapterHints)}
  </section>`;
}

function adapterHints({ adapter, result }: ApprovalRequestView["hints"][number]): Html {
  if (result.status === "pending") {
    return html`<p class="muted">Hints from ${adapter} are loading. Reload shortly.</p>`;
  }
  if (result.status === "unavailable") {
    return html`<p class="muted">Hints from ${adapter} are unavailable.</p>`;
  }
  if (result.hints.length === 0)
    return html`<p class="muted">${adapter} has nothing to point out.</p>`;
  return html`<ul class="hints">
              ${result.hints.map(
                (hint) =>
                  html`<li>${badge(HINT_LABEL[hint.tone], HINT_TONE[hint.tone])} ${hint.text}</li>`,
              )}
            </ul>`;
}

/** What happens if the same call comes again, for Technical. */
function afterwards(request: ApprovalRequestView): string | null {
  switch (request.status) {
    case "pending":
      return null;
    case "approved":
      if (request.script === null) {
        return "Valid once before expiry if this rule still asks about the same call.";
      }
      return "Valid once if the task retries the same call before expiry and this rule still asks.";
    case "denied":
      return "Denied without asking, until it expires.";
    case "expired":
      return "You get a new request.";
    case "executed":
      return "Your rules decide again.";
  }
}

const PROVIDERS: Readonly<Record<string, string>> = {
  gmail: "Gmail",
  outlook: "Outlook",
  github: "GitHub",
  "google-calendar": "Google Calendar",
  linear: "Linear",
  notion: "Notion",
  slack: "Slack",
  stripe: "Stripe",
  http: "HTTP API",
};

/** Who decided and when, or that nobody did before it expired. */
function decidedText(request: ApprovalRequestView, now: Date): string {
  if (request.status === "executed" && request.executedAt !== null) {
    return `Ran ${formatRelative(request.executedAt, now)}`;
  }
  if (request.decision !== null) {
    return `By ${request.decision.by}, ${formatRelative(request.decision.at, now)}`;
  }
  return `Nobody, expired ${formatRelative(request.expiresAt, now)}`;
}

/**
 * Waiting: what it does and when it expires. Decided: who and when, and what
 * the same call gets next. Four rows either way.
 */
function plainRows(request: ApprovalRequestView, now: Date, account: Html, rule: Html): Html {
  if (request.status === "pending") {
    return html`${account}
          ${row("What it does", sentenceCase(actionPhrase(request.action, request.tool)))} ${rule}
          ${row("Expires", relativeLabel(request.expiresAt, now))}`;
  }
  const after = afterwards(request);
  return html`${row("Decided", decidedText(request, now))} ${row("If sent again", after ?? "")} ${account} ${rule}`;
}

const RULE_LAYER: Record<ApprovalOrigin, string> = { org: "org rules", owner: "owner's rules" };
const SURFACE: Record<ApprovalRequestView["surface"], string> = {
  mcp: "MCP",
  cli: "CLI",
  http: "HTTP",
  code: "code",
};

const EXPIRY_LABEL: Record<ApprovalStatus, string> = {
  pending: "Expires",
  approved: "Expires",
  denied: "Denied until",
  expired: "Expired",
  executed: "Expires",
};

/**
 * Details: four plain rows, then Technical for everything an auditor needs
 * (ids, tool names, counts, absolute times, the rule's file). The agent's
 * name isn't repeated here.
 */
export function detailsView(request: ApprovalRequestView, folds: Folds, now: Date): Html {
  const account = row(
    "Account",
    `${request.account}, ${PROVIDERS[request.provider] ?? request.provider}`,
  );
  const rule = row("Rule", `${ruleWords(request.rule)} asked you`);
  const rows = plainRows(request, now, account, rule);
  return fold(
    folds,
    "details",
    false,
    html`Details`,
    html`<div class="ap-fold-body">
      ${rows}
      ${hintsView(request)}
      <details class="ap-technical">
        <summary><span class="fold-label">Technical</span>${CHEV}</summary>
        <dl class="facts">
          <dt>Client</dt>
          <dd>${viaText(request)}</dd>
          <dt>Tool</dt>
          <dd><span class="mono">${request.tool}</span> via ${SURFACE[request.surface]}</dd>
          <dt>Action</dt>
          <dd class="mono">${request.action ?? "None"}</dd>
          <dt>Rule</dt>
          <dd>
            ${formatRule(request.rule)}
            (${RULE_LAYER[request.origin]})
          </dd>
          <dt>Counts</dt>
          <dd>${countsText(request)}</dd>
          <dt>Run</dt>
          <dd class="mono">${request.runId ?? "None"}</dd>
          <dt>Requested</dt>
          <dd>${time(request.createdAt)}</dd>
          ${
            request.decision !== null &&
            html`<dt>Decided</dt>
                <dd>${time(request.decision.at)}</dd>`
          }
          ${
            request.executedAt !== null &&
            html`<dt>Ran</dt>
                <dd>${time(request.executedAt)}</dd>`
          }
          <dt>${EXPIRY_LABEL[request.status]}</dt>
          <dd>${time(request.expiresAt)}</dd>
          <dt>Request</dt>
          <dd class="mono">${request.id}</dd>
        </dl>
      </details>
    </div>`,
    "ap-fold ap-details",
    true,
  );
}
