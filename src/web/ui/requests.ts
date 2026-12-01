import type { SignInSetup } from "../../definitions/sign-in-setup.ts";
import type { ActionDecision, Coverage } from "../../requests/coverage.ts";
import type { AgentRequestStatus } from "../../store/proposals.ts";
import {
  actionBar,
  approvalShell,
  codeChip,
  type Dock,
  pageFold,
  quote,
  shorten,
  technical,
} from "./approval-shell.ts";
import { type DeliveryView, deliveryLines } from "./delivery-lines.ts";
import { formatRelative } from "./format.ts";
import { type Html, html } from "./html.ts";
import { type FormTarget, notice, postForm, time } from "./layout.ts";
import { coverageSummary, decidingRules, groupsView, listView } from "./request-coverage.ts";
import { keyField } from "./request-key.ts";
import {
  type ActiveRulesProps,
  activeRulesNote,
  decideButtons,
  type WithRulesProps,
  withRulesSection,
} from "./request-rules.ts";
import { btn } from "./shadcn/button.ts";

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
  /** The agent's waiting rule proposal that names this account, approvable with it; or null. */
  withRules?: WithRulesProps | null;
  /** Rules from this agent's proposal already added that name this account; or null. */
  activeRules?: ActiveRulesProps | null;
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
  key: {
    what: string;
    url: string;
    permissions: string;
    tradeoff: string;
    login?: string;
  } | null;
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
  const shown = shownCoverage(props);
  const a = shown.actions;
  const line = html`${withRulesLead(props)}${coverageSummary(shown)}`;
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

/** The service as the title names it: an MCP server by its whole host, never cut (I-57). */
function serviceTitle(props: RequestPageProps): string {
  if (props.url === null || !URL.canParse(props.url)) return props.service;
  return `the MCP server at ${new URL(props.url).host}`;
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
  const a = shownCoverage(props).actions;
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
        <dd>${decidingRules(shownCoverage(props))}</dd>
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

/** The coverage the page shows: with the proposed rules in, when they come with it. */
function shownCoverage(props: RequestPageProps): Coverage {
  const effect = props.withRules?.effect;
  if (effect?.ok === true) return effect.coverage;
  return props.coverage;
}

function withRulesLead(props: RequestPageProps): string {
  if (props.withRules?.effect.ok === true) return "With these rules: ";
  return "";
}

/** One line of what the agent could do, then the page's folds side by side. */
function coverageView(props: RequestPageProps): Html {
  return html`${activeRulesNote(props.activeRules ?? null, props.alias)}${
    props.withRules != null && withRulesSection(props.withRules, props.service)
  }<section class="cov" aria-label="What it could do">
    ${coverageFold(props)}
    ${
      props.coverage.mode === "watch" &&
      notice("warn", html`<p>Watch mode is on: calls run even where this says ask.</p>`)
    }
    <div class="ap-folds">${detailsFold(props)}</div>
  </section>`;
}

function pendingPage(props: RequestPageProps): Html {
  const helpId = "request-passkey";
  const buttons = decideButtons(
    {
      id: props.id,
      hash: props.hash,
      open: props.problem === null,
      keyed: props.key !== null,
      withRules: props.withRules ?? null,
      coverage: props.coverage,
    },
    helpId,
  );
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
        ${keyField(props.problem === null, props.key, props.service)}
        ${actionBar({
          yes: buttons.yes,
          no: postForm(
            props.reject,
            {},
            html`<button type="submit" class="${btn("outline")}">Reject</button>`,
          ),
          helpId,
          help: buttons.help,
          showHelp: buttons.showHelp,
        })}
        ${buttons.alt}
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
export function closedTitle(status: Exclude<AgentRequestStatus, "approved">): string {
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
