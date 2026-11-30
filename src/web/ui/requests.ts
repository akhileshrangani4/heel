import type { SignInSetup } from "../../definitions/sign-in-setup.ts";
import type { ActionDecision, Coverage } from "../../requests/coverage.ts";
import type { AgentRequestStatus } from "../../store/proposals.ts";
import {
  actionBar,
  approvalShell,
  cardReason,
  codeChip,
  type Dock,
  pageFold,
  quote,
  shorten,
  technical,
} from "./approval-shell.ts";
import { ceremonyButton } from "./ceremony.ts";
import { type DeliveryView, deliveryLines } from "./delivery-lines.ts";
import { formatRelative } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_RIGHT } from "./icons.ts";
import { type FormTarget, notice, postForm, time } from "./layout.ts";
import { serviceLogo } from "./logos.ts";
import { coverageSummary, decidingRules, groupsView, listView } from "./request-coverage.ts";
import { btn } from "./shadcn/button.ts";

/** One waiting connection request, as the Approvals list shows it. */
export interface RequestCard {
  id: string;
  agent: string;
  /** heel's words: "Gmail", "the MCP server at mcp.example.com". */
  service: string;
  /** For the service's mark. */
  provider: string;
  alias: string;
  why: string | null;
  createdAt: Date;
  expiresAt: Date;
}

/**
 * Connection requests waiting for this person, on the Approvals page. The
 * whole row opens the request: its title link stretches over the row
 * (`.req-card`), and anything else clickable in it sits above that.
 */
export function requestCards(cards: readonly RequestCard[], now: Date): Html | "" {
  if (cards.length === 0) return "";
  return html`<section class="req-section" aria-labelledby="req-connections">
    <h2 id="req-connections" class="req-section-title">
      Connection requests <span class="req-section-count">${String(cards.length)}</span>
    </h2>
    <ul class="req-group" aria-label="Connection requests">
      ${cards.map(
        (card) => html`<li class="req req-card" data-status="pending">
          <span class="req-icon">${serviceLogo(card.provider, card.alias)}</span>
          <span class="req-body">
            <span class="ap-meta"><span class="muted">${formatRelative(card.createdAt, now)}</span></span>
            <a class="req-title req-link" href="/requests/${encodeURIComponent(card.id)}"
              >${shorten(card.agent, 12, 8)} wants to connect <mark>${shorten(card.service, 24, 12)}</mark></a
            >
            ${card.why !== null && cardReason(card.why)}
            ${soonFoot(card.expiresAt, now)}
          </span>
          <span class="req-go" aria-hidden="true">${trusted(CHEVRON_RIGHT)}</span>
        </li>`,
      )}
    </ul>
  </section>`;
}

/** A card's expiry, only when it's close (under a day). */
export function soonFoot(expiresAt: Date, now: Date): Html | "" {
  if (expiresAt.getTime() - now.getTime() < 24 * 3_600_000) {
    return html`<span class="req-foot muted">Expires ${formatRelative(expiresAt, now)}</span>`;
  }
  return "";
}

export interface RequestPageProps {
  id: string;
  agent: string;
  status: AgentRequestStatus;
  service: string;
  provider: string;
  /** The agent's choice of name; how rules and tools will name the account. */
  alias: string;
  /** For an MCP server: its full URL, shown as is. */
  url: string | null;
  /** For an MCP server: whether it signs in with OAuth. */
  oauth: boolean;
  why: string | null;
  createdAt: Date;
  expiresAt: Date;
  decision: { by: string; at: Date } | null;
  now: Date;
  /** The owner's rules and the agent's grants that would cover the account. */
  coverage: Coverage;
  /** Why it can't be connected as asked (the name is taken), or null. */
  problem: string | null;
  /** Sign-in this heel can't do yet for the provider. */
  setup: SignInSetup | null;
  /** Binds the passkey to exactly what's shown. */
  hash: string;
  reject: FormTarget;
  /** After approving: the form that starts the account's sign-in, when it needs one. */
  signIn: FormTarget | null;
  outcome: "approved" | "rejected" | null;
  /** heel couldn't check the pasted key with its service, so it was stored as it is. */
  unchecked?: boolean;
  /** For a service that uses a key: what key it takes and where to make it. The owner pastes it here, never the agent. */
  key: { what: string; url: string; permissions: string; tradeoff: string } | null;
  /** Phones: pin the action bar to the bottom, or keep it in the panel. */
  dock?: Dock;
  /** Design round: actions grouped by outcome (`groups`) or one list, outcome per row (`list`). */
  coverageLayout?: "groups" | "list";
  /** The viewer's own notifications about this request; null or left out shows none. */
  deliveries?: readonly DeliveryView[] | null;
}

// ── What the agent could do with it ─────────────────────────────────────────

/** "See what it can do": the actions by outcome, risky ones flagged. One level, no folds inside. */
/**
 * The coverage line is itself the fold: "Reads run on their own. Everything
 * else asks you." opens to the actions by outcome. Screen readers also hear
 * "See what it can do". An MCP server has no actions to list: just the line.
 */
function coverageFold(props: RequestPageProps): Html {
  const a = props.coverage.actions;
  const line = coverageSummary(props.coverage);
  if (a.kind === "opaque") return html`<p class="cov-summary">${line}</p>`;
  return html`<details class="ap-more cov-more" name="ap-page">
    <summary><span class="fold-label cov-summary">${line}<span class="visually-hidden"> See what it can do.</span></span></summary>
    <div class="ap-fold-body">
      ${actionsView(props.coverageLayout, a.actions)}
      <p class="cov-change"><a href="/rules">Change rules</a></p>
    </div>
  </details>`;
}

function actionsView(
  layout: RequestPageProps["coverageLayout"],
  actions: readonly ActionDecision[],
): Html {
  if (layout === "list") return listView(actions);
  return groupsView(actions);
}

// ── The page ────────────────────────────────────────────────────────────────

/** The service as the title names it, with a long MCP host shortened (the full URL is in Details). */
function serviceTitle(props: RequestPageProps): string {
  if (props.url === null || !URL.canParse(props.url)) return props.service;
  return `the MCP server at ${shorten(new URL(props.url).host, 16, 12)}`;
}

/** "as `alias`", shortened when long; left out when it's just the service's own name. */
function asAlias(props: RequestPageProps): Html | "" {
  // A long alias stays out of the title; Details has it whole.
  if (props.alias === props.provider || props.alias.length > 20) return "";
  return html` as <code class="ap-short" title="${props.alias}">${shorten(props.alias)}</code>`;
}

/**
 * Details: at most four plain rows, then the Technical fold (ids, times, the
 * deciding rules, tool names). The agent's name only when the title cut it.
 */
function detailsFold(props: RequestPageProps): Html {
  const a = props.coverage.actions;
  return pageFold(
    "Details",
    html`<dl class="facts ap-facts-list">
        ${
          shorten(props.agent, 12, 8) !== props.agent &&
          html`<dt>Agent</dt>
              <dd>${codeChip(props.agent, `agent-${props.id}`)}</dd>`
        }
        <dt>Name</dt>
        <dd>${codeChip(props.alias, `alias-${props.id}`)}</dd>
        ${
          props.url !== null &&
          html`<dt>Server</dt>
              <dd>${codeChip(props.url, `url-${props.id}`)}</dd>`
        }
      </dl>
      ${technical(html`<dl class="facts ap-facts-list">
        <dt>Request</dt>
        <dd>${codeChip(props.id, `id-${props.id}`)}</dd>
        <dt>Asked</dt>
        <dd>${time(props.createdAt)}</dd>
        ${decidedOrExpires(props)}
        <dt>Rules</dt>
        <dd>${decidingRules(props.coverage)}</dd>
        ${
          a.kind !== "opaque" &&
          html`<dt>Tools</dt>
              <dd class="mono">${a.actions.map((d) => d.tool).join(", ")}</dd>`
        }
      </dl>`)}`,
  );
}

function decidedOrExpires(props: RequestPageProps): Html {
  if (props.decision === null) {
    return html`<dt>Expires</dt>
              <dd>${time(props.expiresAt)}</dd>`;
  }
  return html`<dt>Decided</dt>
              <dd>By ${props.decision.by}, ${time(props.decision.at)}</dd>`;
}

/** One line of what the agent could do, then the page's folds side by side. */
function coverageView(props: RequestPageProps): Html {
  return html`<section class="cov" aria-label="What it could do">
    ${coverageFold(props)}
    ${
      props.coverage.mode === "watch" &&
      notice("warn", html`<p>Watch mode is on: calls run even where this says ask.</p>`)
    }
    <div class="ap-folds">${detailsFold(props)}</div>
  </section>`;
}

function keyField(props: RequestPageProps): Html | "" {
  if (props.problem !== null || props.key === null) return "";
  return html`<fieldset id="request-key" class="ap-key-field">
    <div class="ap-key-head">
      <label for="request-key-input">${props.service} key</label>
      ${pageFold(
        "Where do I get this key?",
        html`<p>${props.key.what}. <a href="${props.key.url}" target="_blank" rel="noopener noreferrer">Make one</a>.</p>
          <p>${props.key.permissions}</p>
          <p>${props.key.tradeoff}</p>
          <p>Only heel keeps it. The agent never sees it.</p>`,
        "ap-hint",
      )}
    </div>
    <input
      id="request-key-input"
      name="key"
      type="password"
      autocomplete="new-password"
      data-1p-ignore
      data-lpignore="true"
      data-bwignore
      spellcheck="false"
      required
    />
  </fieldset>`;
}

function pendingPage(props: RequestPageProps): Html {
  const helpId = "request-passkey";
  const trust =
    props.url !== null && html`<p class="ap-warn" role="note">Only connect servers you trust.</p>`;
  const problem = props.problem !== null && notice("error", html`<p>${props.problem}</p>`);
  const setup =
    props.setup !== null &&
    notice(
      "warn",
      html`<p>
            ${props.setup.label} sign-in isn't set up here. Set
            <span class="mono">${props.setup.configKey}</span> (<a href="${props.setup.docsUrl}">how</a>).
          </p>`,
    );
  return approvalShell({
    kind: "connection",
    crumb: "",
    dock: props.dock ?? "pinned",
    title: html`${shorten(props.agent, 12, 8)} wants to connect ${serviceTitle(props)}${asAlias(props)}`,
    quote: quote(props.agent, props.why),
    status: expiryBadge(props.expiresAt, props.now),
    side: html`${trust}${problem}${setup}
      <section class="ap-decide" aria-label="Decide">
        ${keyField(props)}
        ${actionBar({
          yes: connectButton(props, helpId),
          no: postForm(
            props.reject,
            {},
            html`<button type="submit" class="${btn("outline")}">Reject</button>`,
          ),
          helpId,
          help: "Your passkey confirms it. Nothing is connected or contacted until then.",
        })}
      </section>
      ${deliveryLines(props.deliveries ?? null, props.now)}`,
    main: coverageView(props),
  });
}

/** The badge beside the status, only when the request expires within a day. */
export function expiryBadge(expiresAt: Date, now: Date): Html | "" {
  if (expiresAt.getTime() - now.getTime() < 24 * 3_600_000) {
    return html`<span class="badge" data-tone="warn">Expires ${formatRelative(expiresAt, now)}</span>`;
  }
  return "";
}

/** Nothing to connect while there is a problem; a key, when the service takes one, rides with the passkey. */
function connectButton(props: RequestPageProps, helpId: string): Html | "" {
  if (props.problem !== null) return "";
  return ceremonyButton({
    callback: { handler: "approveConnection" },
    intent: "connect",
    label: "Connect it",
    tone: "primary",
    binding: { requestId: props.id, hash: props.hash },
    describedBy: helpId,
    ...(props.key !== null && { optionsFrom: "request-key" }),
  });
}

/** After approving: the page becomes the confirmation (note 11). */
function connectedPage(props: RequestPageProps): Html {
  const needsSignIn = props.signIn !== null;
  const name = html`<code class="ap-short" title="${props.alias}">${shorten(props.alias)}</code>`;
  // No "Back to Approvals" button: the link back is already at the top.
  const next =
    needsSignIn &&
    html`<div class="ap-next-action">${postForm(
      props.signIn as FormTarget,
      { alias: props.alias },
      html`<button type="submit" class="${btn()}">Sign in to ${props.service}</button>`,
    )}</div>`;
  return approvalShell({
    kind: "connection",
    crumb: "",
    dock: "inline",
    title: html`${name} is ${addedOrConnected(needsSignIn)}`,
    ...(needsSignIn && { why: "Sign in to finish." }),
    side: html`${
      props.unchecked === true &&
      notice(
        "warn",
        html`<p>heel couldn't check the key. If calls fail, replace it on Connections.</p>`,
      )
    }
      ${next}`,
    main: coverageView(props),
  });
}

/** Added while it still needs a sign-in; connected once agents can use it. */
function addedOrConnected(needsSignIn: boolean): string {
  if (needsSignIn) return "added";
  return "connected";
}

const CLOSED: Record<Exclude<AgentRequestStatus, "pending" | "approved">, string> = {
  rejected: "Rejected",
  expired: "Expired",
  superseded: "Replaced by a newer request",
  connected: "Connected another way",
};

/** A pending request past its expiry reads as expired. */
function closedTitle(status: Exclude<AgentRequestStatus, "approved">): string {
  if (status === "pending") return CLOSED.expired;
  return CLOSED[status];
}

/** One request: what the agent asks for, what it would let the agent do, and the controls. */
export function requestPage(props: RequestPageProps): Html {
  if (props.status === "approved") return connectedPage(props);
  const pending = props.status === "pending" && props.expiresAt > props.now;
  if (pending) return pendingPage(props);
  return approvalShell({
    kind: "connection",
    crumb: "",
    dock: "inline",
    title: html`${closedTitle(props.status)}`,
    side: html`<div class="ap-folds">${detailsFold(props)}</div>`,
  });
}
