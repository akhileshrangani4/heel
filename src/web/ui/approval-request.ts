import type { RuleRef, Surface } from "../../core/call.ts";
import type { ApprovalHints } from "../../core/hints.ts";
import type { ApprovalScript } from "../../gateway/pipeline/ports.ts";
import type { ApprovalOrigin, ApprovalStatus } from "../../store/approvals.ts";
import type { Failure } from "../../util/result.ts";
import {
  argumentsView,
  type EmailLayout,
  emailView,
  httpView,
  mergeView,
  rawArguments,
} from "./approval-content.ts";
import { decisionControls } from "./approval-decide.ts";
import { detailsView, HINT_LABEL, HINT_TONE } from "./approval-details.ts";
import { type Folds, fold } from "./approval-fold.ts";
import { ICONS } from "./approval-icons.ts";
import { approvalShell, type Dock } from "./approval-shell.ts";
import { taskRow, taskView } from "./approval-task.ts";
import { askSentence, biggestRisk } from "./approval-words.ts";
import type { CeremonyCallback } from "./ceremony.ts";
import { type DeliveryView, deliveryLines } from "./delivery-lines.ts";
import { formatPauseScope, formatRelative } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { badge, notice, type PauseNotice, type Tone } from "./layout.ts";
import { type EmailPreview, type HttpPreview, type MergePreview, middle } from "./summary.ts";

/** A count condition on the deciding rule, with this call's items included (I-24). */
export interface CountWindow {
  per: "run" | "hour";
  total: number;
  over: number;
}

export interface ApprovalRequestView {
  id: string;
  callHash: string;
  status: ApprovalStatus;
  /** `org` asks are approved once by an org admin and never stand. */
  origin: ApprovalOrigin;
  agent: string;
  runId: string | null;
  account: string;
  provider: string;
  surface: Surface;
  tool: string;
  action: string | null;
  rule: RuleRef;
  /**
   * The agent's own reason (MCP `heel_reason`, the HTTP proxy's `Heel-Reason`,
   * `heel run --reason`), or null. What the agent claims,
   * never what the call does: it's shown apart from heel's facts, as quoted words.
   */
  reason: string | null;
  /** The code-mode task the call came from, as the agent wrote it, or null. */
  script: ApprovalScript | null;
  /** The MCP client the agent used, as that client named itself; null when unknown. */
  client: string | null;
  /** The canonical, post-rewrite arguments: exactly what will run. */
  args: unknown;
  /** The email a send or a draft holds; null for anything else. */
  email: EmailPreview | null;
  /** The merge view, for `github.merge`; null for anything else. */
  merge: MergePreview | null;
  /** The HTTP proxy view, with the body decoded; null for other surfaces. */
  http?: HttpPreview | null;
  items: number;
  counts: readonly CountWindow[];
  createdAt: Date;
  /** Pending: 24 h after creation. Approved: 1 h after the decision. */
  expiresAt: Date;
  decision: { by: string; at: Date } | null;
  executedAt: Date | null;
  /**
   * What each approval adapter said (core/hints.ts), or `pending` while one
   * hasn't answered yet; empty when none are configured.
   */
  hints: readonly { adapter: string; result: ApprovalHints | { status: "pending" } }[];
}

export interface ApprovalRequestProps {
  now: Date;
  /** The request, or why it couldn't be loaded. */
  load: { ok: true; request: ApprovalRequestView } | Failure<"load_failed">;
  /** A pause covering this request's agent, account or provider. */
  pause: PauseNotice | null;
  /** Starts the passkey ceremony for approve, approve-as-standing and deny (I-56). */
  onDecide: CeremonyCallback;
  /** The viewer's remembered sections for this kind of request; none by default. */
  folds?: Folds;
  /** The task waiting on this call runs in the background: approving starts it again at once. */
  background?: boolean;
  emailLayout?: EmailLayout;
  /** Phones: pin the action bar to the bottom of the screen (the default), or keep it in the page. */
  dock?: Dock;
  /** The viewer's own notifications about this request; null or left out shows none. */
  deliveries?: readonly DeliveryView[] | null;
}

/**
 * A menu marked `data-heel-reset` goes back to its default choices when it
 * closes, so a choice made and abandoned never stays behind a button.
 * Presentation only: it decides nothing. Part of the decision pages' script.
 */
export const MENU_RESET_SCRIPT = `
document.addEventListener("toggle", (event) => {
  const menu = event.target;
  if (!(menu instanceof HTMLDetailsElement) || menu.open || !menu.hasAttribute("data-heel-reset")) return;
  for (const input of menu.querySelectorAll("input")) input.checked = input.defaultChecked;
}, true);
`;

/** What remembered folds are keyed by: the action, or `provider:tool` without one. */
export function foldKind(
  request: Pick<ApprovalRequestView, "action" | "provider" | "tool">,
): string {
  return request.action ?? `${request.provider}:${request.tool}`;
}

const STATUS_BADGE: Record<ApprovalStatus, { label: string; tone: Tone | "muted" }> = {
  pending: { label: "Pending", tone: "warn" },
  approved: { label: "Approved", tone: "ok" },
  denied: { label: "Denied", tone: "error" },
  expired: { label: "Expired", tone: "muted" },
  executed: { label: "Ran once", tone: "info" },
};

/** The status as a badge, for the approvals list. */
export function approvalStatusBadge(status: ApprovalStatus): Html {
  const { label, tone } = STATUS_BADGE[status];
  return badge(label, tone);
}

/** A stable colour per agent name, so two agents never look alike at a glance. */
function agentHue(name: string): number {
  let hue = 7;
  for (const c of name) hue = (hue * 31 + (c.codePointAt(0) ?? 0)) % 360;
  return hue;
}

/** Expiry shows only when it's close. */
const CLOSE_MS = 2 * 60 * 60 * 1000;

/** Who is asking, named once. Everywhere else the page says "the agent". */
function whoView(request: ApprovalRequestView, now: Date): Html {
  const soon =
    request.status === "pending" && request.expiresAt.getTime() - now.getTime() < CLOSE_MS;
  return html`<div class="ap-who">
    <span class="ap-avatar" style="--hue:${String(agentHue(request.agent))}" aria-hidden="true"
      >${request.agent.charAt(0).toUpperCase()}</span
    >
    <span class="ap-agent" title="${request.agent}">${middle(request.agent)}</span>
    ${soon && html`<span class="ap-soon">Expires ${formatRelative(request.expiresAt, now)}</span>`}
  </div>`;
}

/** The agent's reason, set apart and marked as its own: heel didn't check it. */
function reasonView(request: ApprovalRequestView): Html | "" {
  if (request.reason === null) return "";
  return html`<figure class="reason ap-says">
    <figcaption>The agent says <span class="ap-unchecked">Not checked</span></figcaption>
    <blockquote>${request.reason}</blockquote>
  </figure>`;
}

/** A decided request is one word, and nothing else. */
const OUTCOME: Record<
  Exclude<ApprovalStatus, "pending">,
  { word: string; tone: Tone | "muted"; icon: keyof typeof ICONS }
> = {
  approved: { word: "Approved", tone: "ok", icon: "check" },
  executed: { word: "Ran", tone: "info", icon: "check" },
  denied: { word: "Denied", tone: "error", icon: "x" },
  expired: { word: "Expired", tone: "muted", icon: "clock" },
};

/**
 * On a decided page the content (the email, the merge, the raw arguments,
 * the task's steps) sits in a closed "What was asked" fold, whole (I-57).
 * Set to false to show it open in the main flow, as a pending page does.
 */
const FOLD_DECIDED_CONTENT = true;

/** heel's risk line and the adapters' "check" hints: the page's one short note. */
function riskView(request: ApprovalRequestView): Html | "" {
  if (request.status !== "pending") return "";
  const risk = biggestRisk(request);
  const checks = request.hints.flatMap(({ result }) => {
    if (result.status !== "ok") return [];
    return result.hints.filter((h) => h.tone === "warn");
  });
  if (risk === null && checks.length === 0) return "";
  return html`${
    risk !== null &&
    html`<p class="ap-risk" role="note"><span class="ap-risk-icon">${trusted(ICONS.alert)}</span><span><span class="ap-risk-word">Check:</span> ${risk}</span></p>`
  }${
    checks.length !== 0 &&
    html`<ul class="ap-check-hints" aria-label="Hints to check">
          ${checks.map((h) => html`<li>${badge(HINT_LABEL[h.tone], HINT_TONE[h.tone])} ${h.text}</li>`)}
        </ul>`
  }`;
}

/** A decided request's title: one word, and nothing else. */
function outcomeTitle(request: ApprovalRequestView): Html {
  if (request.status === "pending") return html``;
  const { word, tone, icon } = OUTCOME[request.status];
  return html`<span class="ap-outcome" data-tone="${tone}"
    ><span class="ap-outcome-icon">${trusted(ICONS[icon])}</span>${word}</span
  >`;
}

/**
 * A decided request: the word, what was asked in one sentence (the agent
 * named once, here), the agent's words whole, then the content and Details
 * in closed folds. The link back to the list is the shell's, at the top.
 * Nothing can be decided here any more; an expired request can't be
 * approved (I-55), so it shows no controls at all.
 */
function decidedPage(request: ApprovalRequestView, folds: Folds, now: Date, content: Html): Html {
  const ask = askSentence(request);
  return approvalShell({
    kind: "call",
    crumb: "",
    dock: "inline",
    foldKind: foldKind(request),
    title: outcomeTitle(request),
    why: `${middle(request.agent)} asked to ${ask.charAt(0).toLowerCase()}${ask.slice(1)}`,
    side: html``,
    main: html`${reasonView(request)}
      ${askedFold(folds, content)}
      ${detailsView(request, folds, now)}`,
  });
}

function askedFold(folds: Folds, content: Html): Html {
  if (!FOLD_DECIDED_CONTENT) return content;
  return fold(
    folds,
    "asked",
    false,
    html`What was asked`,
    html`<div class="ap-fold-body">${content}</div>`,
    "ap-fold ap-asked",
    true,
  );
}

/** The content as it will land: an email, a merge, an HTTP request, or else the arguments. */
function contentView(request: ApprovalRequestView, folds: Folds, layout: EmailLayout): Html {
  if (request.email !== null) return emailView(request, request.email, folds, layout);
  if (request.merge !== null) return mergeView(request, request.merge);
  if (request.http) return httpView(request, request.http);
  return argumentsView(request);
}

function pauseLock(pause: PauseNotice | null): Html | "" {
  if (pause === null) return "";
  return notice(
    "warn",
    html`<p>
            Approving is unavailable while ${formatPauseScope(pause.scope, pause.target)}
            is paused. You can still deny.
          </p>`,
  );
}

/**
 * The approval page body. Top to bottom: who is
 * asking (named once), what will happen in one sentence, the agent's reason
 * set apart, heel's one note, the content as it will land with its raw
 * arguments a tap away, then Deny and Approve once, pinned on a phone. The
 * arguments are on the page, in full, in every state (I-57).
 */
export function approvalRequest(props: ApprovalRequestProps): Html {
  if (!props.load.ok) {
    return html`<h1>Approval request</h1>
      ${notice(
        "error",
        html`<p><strong>This request couldn't be loaded.</strong> ${props.load.message}</p>
          <p>Nothing was decided.</p>`,
      )}`;
  }
  const request = props.load.request;
  const folds: Folds = props.folds ?? new Map();
  const pending = request.status === "pending";
  const view = contentView(request, folds, props.emailLayout ?? "mail");
  const content = html`${view} ${rawArguments(request, folds)}
    ${taskView(request, props.background === true, folds)}`;
  if (!pending) return decidedPage(request, folds, props.now, content);
  const lock = pauseLock(props.pause);
  // One column, no side panel: the content, then the decision under it.
  return approvalShell({
    kind: "call",
    crumb: "",
    dock: props.dock ?? "pinned",
    foldKind: foldKind(request),
    lead: whoView(request, props.now),
    title: html`${askSentence(request)}`,
    side: html``,
    main: html`${lock} ${reasonView(request)} ${taskRow(request)} ${riskView(request)}
      ${content}
      ${decisionControls(request, props.pause, props.onDecide)}
      ${deliveryLines(props.deliveries ?? null, props.now)}
      ${detailsView(request, folds, props.now)}`,
  });
}
