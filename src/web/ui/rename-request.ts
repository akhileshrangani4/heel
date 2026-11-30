import type { RenameRules } from "../../core/rules/agent-rules.ts";
import type { AgentRequestStatus } from "../../store/proposals.ts";
import {
  actionBar,
  approvalShell,
  codeChip,
  pageFold,
  quote,
  technical,
} from "./approval-shell.ts";
import { ceremonyButton } from "./ceremony.ts";
import { type Html, html } from "./html.ts";
import { type FormTarget, notice, postForm, time } from "./layout.ts";
import { closedTitle, expiryBadge } from "./requests.ts";
import { btn } from "./shadcn/button.ts";

/**
 * An agent asking its owner for a new name. It leads with the ask, then the
 * rules that stop and start naming the agent, since rules match agents by
 * name. The passkey approves both names, so the page shows both whole
 * wherever it names them, never cut (I-57).
 */

export interface RenamePageProps {
  id: string;
  /** The agent's name when it asked. */
  from: string;
  /** The name it wants. */
  to: string;
  status: AgentRequestStatus;
  why: string | null;
  createdAt: Date;
  expiresAt: Date;
  decision: { by: string; at: Date } | null;
  now: Date;
  /** The owner's rules that name `from` but not `to`, and the other way round. */
  rules: RenameRules;
  /** Why it can't be renamed as asked, or null. */
  problem: string | null;
  /** Binds the passkey to the request and both names. */
  hash: string;
  reject: FormTarget;
  /** Just approved on this page. */
  approved: boolean;
}

/** A name as a code chip that wraps, never cut. */
function whole(name: string): Html {
  return html`<span class="ap-code"><code>${name}</code></span>`;
}

/** "1 rule names x" or "2 rules name x". */
function rulesName(n: number, name: string): Html {
  if (n === 1) return html`1 rule names ${whole(name)}`;
  return html`${String(n)} rules name ${whole(name)}`;
}

function ruleGroup(rules: readonly string[], name: string, change: string): Html | "" {
  if (rules.length === 0) return "";
  return html`<p>${rulesName(rules.length, name)} and ${change}.</p>
    <ul class="cov-rules">
      ${rules.map((rule) => html`<li class="muted"><span class="mono">${rule}</span></li>`)}
    </ul>`;
}

/** What happens to the rules: before approving, and after. */
function changes(status: AgentRequestStatus): { stop: string; start: string } {
  if (status === "approved") return { stop: "no longer applies", start: "now applies" };
  return { stop: "will stop applying", start: "will start applying" };
}

/** Which rules the rename moves the agent out of and into. */
function rulesView(props: RenamePageProps): Html {
  const { stop, start } = props.rules;
  const change = changes(props.status);
  const none =
    stop.length === 0 &&
    start.length === 0 &&
    html`<p>No rule names ${whole(props.from)} or ${whole(props.to)}, so the same rules apply.</p>`;
  return html`<section class="cov" aria-label="Rules">
    ${none}
    ${ruleGroup(stop, props.from, change.stop)}
    ${ruleGroup(start, props.to, change.start)}
    <p class="cov-change"><a href="/rules">Change rules</a></p>
    <div class="ap-folds">${detailsFold(props)}</div>
  </section>`;
}

function detailsFold(props: RenamePageProps): Html {
  return pageFold(
    "Details",
    html`<dl class="facts ap-facts-list">
        <dt>Old name</dt>
        <dd>${codeChip(props.from, `from-${props.id}`)}</dd>
        <dt>New name</dt>
        <dd>${codeChip(props.to, `to-${props.id}`)}</dd>
      </dl>
      ${technical(html`<dl class="facts ap-facts-list">
        <dt>Request</dt>
        <dd>${codeChip(props.id, `id-${props.id}`)}</dd>
        <dt>Asked</dt>
        <dd>${time(props.createdAt)}</dd>
        ${decidedOrExpires(props)}
      </dl>`)}`,
  );
}

function decidedOrExpires(props: RenamePageProps): Html {
  if (props.decision === null) {
    return html`<dt>Expires</dt>
        <dd>${time(props.expiresAt)}</dd>`;
  }
  return html`<dt>Decided</dt>
        <dd>By ${props.decision.by}, ${time(props.decision.at)}</dd>`;
}

function renameButton(props: RenamePageProps, helpId: string): Html | "" {
  if (props.problem !== null) return "";
  return ceremonyButton({
    callback: { handler: "approveConnection" },
    intent: "connect",
    label: "Rename it",
    tone: "primary",
    binding: { requestId: props.id, hash: props.hash },
    describedBy: helpId,
  });
}

function pendingPage(props: RenamePageProps): Html {
  const helpId = "request-passkey";
  return approvalShell({
    kind: "connection",
    crumb: "",
    dock: "pinned",
    title: html`${whole(props.from)} wants to be called ${whole(props.to)}`,
    quote: quote(props.from, props.why),
    status: expiryBadge(props.expiresAt, props.now),
    side: html`<p>It keeps its token and history. The old name stays taken.</p>
      ${props.problem !== null && notice("error", html`<p>${props.problem}</p>`)}
      <section class="ap-decide" aria-label="Decide">
        ${actionBar({
          yes: renameButton(props, helpId),
          no: postForm(
            props.reject,
            {},
            html`<button type="submit" class="${btn("outline")}">Reject</button>`,
          ),
          helpId,
          help: "Your passkey confirms it. Nothing changes until then.",
        })}
      </section>`,
    main: rulesView(props),
  });
}

/** One rename request: the ask, the rules it moves, and the controls. */
export function renamePage(props: RenamePageProps): Html {
  if (props.status === "approved") {
    return approvalShell({
      kind: "connection",
      crumb: "",
      dock: "inline",
      title: html`${whole(props.from)} is now ${whole(props.to)}`,
      ...(props.approved && { why: "It keeps its token and history." }),
      side: html``,
      main: rulesView(props),
    });
  }
  if (props.status === "pending" && props.expiresAt > props.now) return pendingPage(props);
  return approvalShell({
    kind: "connection",
    crumb: "",
    dock: "inline",
    title: html`${closedTitle(props.status)}`,
    side: html`<div class="ap-folds">${detailsFold(props)}</div>`,
  });
}
