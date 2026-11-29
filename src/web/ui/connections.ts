import type { SignInSetup } from "../../definitions/sign-in-setup.ts";
import type { AccountStatus } from "../../store/schema/org.ts";
import { connectForm } from "./connect-form.ts";
import { rowControls } from "./connection-manage.ts";
import { dialog, dialogTrigger } from "./dialog.ts";
import { formatRelative, middle } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_DOWN } from "./icons.ts";
import { badge, type FormTarget, notice, postForm, time } from "./layout.ts";
import { serviceLogo } from "./logos.ts";
import { type ServiceChoice, serviceChoices } from "./service-choices.ts";
import { btn } from "./shadcn/button.ts";

export interface ConnectionRow {
  alias: string;
  provider: string;
  status: AccountStatus;
  /** The server wants OAuth sign-in, done from this page. */
  signsIn: boolean;
  /** It signs in through an OAuth client heel.yaml doesn't have yet. */
  setup: SignInSetup | null;
  /** It holds an API key (not a sign-in), which can be replaced here. */
  holdsKey?: boolean;
  /** When heel last decided a call on it, from the audit log; null if never. */
  lastUsedAt?: Date | null;
  /** Who else may use it, and who decides its asks, by name. */
  sharing?: {
    sharedWith: readonly { user?: string; group?: string }[];
    approvers: readonly { user?: string; group?: string; repo?: string }[];
  };
}

export type ConnectionsOutcome =
  | { kind: "none" }
  | { kind: "connected"; alias: string }
  | { kind: "failed"; alias: string; message: string }
  | { kind: "added" | "rekeyed" | "removed" | "sharing"; alias: string; unchecked: boolean };

export interface ConnectionsProps {
  rows: readonly ConnectionRow[];
  outcome: ConnectionsOutcome;
  signInForm: FormTarget;
  /** For "last used 3 h ago"; defaults to the time of rendering. */
  now?: Date;
  /** Connecting, replacing a key and removing from here. */
  manage?: {
    csrfToken: string;
    /** Everyone else on this heel, by name: who an account can be shared with. */
    people?: readonly string[];
    /** People sign in with an IdP, so its groups can be named. */
    groups?: boolean;
    /** Admins name approvers; owners see who they are. */
    admin?: boolean;
  };
  /** The add-a-connection dialog open on load, optionally with a service picked (preview states). */
  connect?: {
    open?: boolean;
    picked?: string;
    /** Preview only: a longer list of services than heel has, to show the list layout. */
    choices?: readonly ServiceChoice[];
    /** Preview only: what's typed in search. */
    query?: string;
  };
}

function outcomeNotice(outcome: ConnectionsOutcome): Html | "" {
  switch (outcome.kind) {
    case "none":
      return "";
    case "connected":
      return notice("ok", html`<p>Signed in to <strong>${outcome.alias}</strong>.</p>`);
    case "failed":
      return notice(
        "error",
        html`<p><strong>Signing in${outcome.alias === "" ? "" : html` to ${outcome.alias}`} didn't work.</strong> ${outcome.message}</p>`,
      );
    case "added":
    case "rekeyed": {
      const said =
        outcome.kind === "added"
          ? html`Connected <strong>${outcome.alias}</strong>.`
          : html`Replaced <strong>${outcome.alias}</strong>'s key.`;
      return notice(
        "ok",
        html`<p>${said}${outcome.unchecked ? " heel couldn't check the key." : ""}</p>`,
      );
    }
    case "sharing":
      return notice(
        "ok",
        html`<p>Changed who can use <strong>${outcome.alias}</strong> and who approves its requests.</p>`,
      );
    case "removed":
      return notice(
        "info",
        html`<p>Removed <strong>${outcome.alias}</strong> and its stored key.</p>`,
      );
  }
}

/** lucide's plug, for the empty state. */
const PLUG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/></svg>`;

/** The commands that do the same from the machine heel runs on. */
const CLI_FOLD = html`<details class="connect-cli">
  <summary>From the command line${trusted(CHEVRON_DOWN)}</summary>
  <p class="muted">On the machine heel runs on.</p>
  <pre class="args">heel connect github --as github --credential-stdin
heel connect gmail --as gmail-work
heel connect mcp --as notes --url https://notes.example.com/mcp --oauth</pre>
</details>`;

/** Signing in needs the operator's own OAuth client first: say which key, and where the steps are. */
function setupNeeded(setup: SignInSetup): Html {
  return html`<span class="muted"
    >Needs ${setup.label} sign-in set up: <code>${setup.configKey}</code>.
    <a href="${setup.docsUrl}" target="_blank" rel="noopener">How</a></span
  >`;
}

/** A provider as people say it: "Gmail", "GitHub", "MCP server". */
export function providerLabel(provider: string): string {
  const known: Record<string, string> = {
    gmail: "Gmail",
    "google-calendar": "Google Calendar",
    outlook: "Outlook",
    github: "GitHub",
    slack: "Slack",
    linear: "Linear",
    notion: "Notion",
    stripe: "Stripe",
    mcp: "MCP server",
    http: "HTTP API",
    "cli:gh": "gh CLI",
  };
  const prefix = provider.split(":")[0] ?? provider;
  return known[provider] ?? (prefix === "cli" ? "CLI" : (known[prefix] ?? provider));
}

/**
 * The one next step a row shows, or nothing when the account is ready and
 * needs none: a sign-in button (on the right of the row) or a hint to set
 * something up first (a muted line under the name).
 */
function nextStep(
  row: ConnectionRow,
  signInForm: FormTarget,
): { kind: "action" | "hint"; html: Html } | null {
  const ready = row.status === "active";
  // A client to configure matters only to an account that still has to sign in.
  if (row.setup !== null && !ready) return { kind: "hint", html: setupNeeded(row.setup) };
  if (row.signsIn && row.setup === null) {
    return {
      kind: "action",
      html: postForm(
        signInForm,
        { alias: row.alias },
        html`<button type="submit" class="${btn(ready ? "outline" : "default", "sm")}">${ready ? "Sign in again" : "Sign in"}</button>`,
      ),
    };
  }
  if (!ready) {
    return {
      kind: "hint",
      html: html`<span class="muted"
        >Give heel a new key: <code>heel account set ${row.alias} --credential-stdin</code></span
      >`,
    };
  }
  return null;
}

/** The status in words; colour only repeats it. */
function statusPill(row: ConnectionRow): Html {
  if (row.status === "active") return badge("Ready", "ok");
  if (row.setup !== null) return badge("Set up first", "warn");
  if (row.signsIn) return badge("Needs sign-in", "warn");
  return badge("Needs a new key", "error");
}

function lastUsed(row: ConnectionRow, now: Date): Html {
  const at = row.lastUsedAt ?? null;
  if (at === null) return html`<span class="muted">Not used yet</span>`;
  return html`<span class="muted">Used ${formatRelative(at, now)}</span><span class="visually-hidden">, ${time(at)}</span>`;
}

/**
 * The accounts a person owns, and sign-in for the ones whose server wants it.
 * Signing in happens on the server's own page; heel keeps the tokens
 * in its vault and never shows them.
 */
export function connectionsPage(props: ConnectionsProps): Html {
  const now = props.now ?? new Date();
  const waiting = props.rows.filter((row) => row.status !== "active").length;
  const canAdd = props.manage !== undefined;
  const addButton = canAdd
    ? dialogTrigger({ dialogId: "connect-another", label: "Add connection" })
    : "";
  return html`<div class="conn-page-head">
      <div>
        <h1>Connections</h1>
      </div>
      ${addButton}
    </div>
    ${outcomeNotice(props.outcome)}
    ${
      props.rows.length === 0
        ? html`<div class="req-empty conn-empty">
            <span class="req-empty-icon conn-empty-icon">${trusted(PLUG)}</span>
            <p class="req-empty-title">No accounts yet</p>
            ${canAdd ? dialogTrigger({ dialogId: "connect-another", label: "Add connection", className: btn("outline", "sm") }) : html`<p class="muted">From the command line: <code>heel connect &lt;service&gt; --as &lt;name&gt;</code></p>`}
          </div>`
        : html`<section class="conn-table" aria-labelledby="conn-count">
            <p class="conn-table-head" id="conn-count">
              ${props.rows.length === 1 ? "1 account" : `${props.rows.length} accounts`}${
                waiting === 0 ? "" : `, ${waiting} need${waiting === 1 ? "s" : ""} you`
              }
            </p>
            <ul class="conn-rows" aria-label="Your accounts">
              ${props.rows.map((row, index) => {
                const step = nextStep(row, props.signInForm);
                return html`<li class="conn" data-alias="${row.alias}" data-status="${row.status}">
                  <div class="conn-main">
                    <span class="conn-icon">${serviceLogo(row.provider, row.alias)}</span>
                    <div class="conn-id">
                      <h2 class="conn-name mono" title="${row.alias}">${middle(row.alias)}</h2>
                      <p class="muted conn-kind">${providerLabel(row.provider)} · ${lastUsed(row, now)}</p>
                      ${step?.kind === "hint" ? html`<p class="conn-step conn-hint">${step.html}</p>` : ""}
                    </div>
                    <div class="conn-status">${statusPill(row)}</div>
                    <div class="conn-actions">
                      ${step?.kind === "action" ? html`<div class="conn-step">${step.html}</div>` : ""}
                      ${props.manage === undefined ? "" : rowControls(row, props.manage, index)}
                    </div>
                  </div>
                </li>`;
              })}
            </ul>
          </section>`
    }
    ${
      canAdd
        ? dialog({
            id: "connect-another",
            title: "Add a connection",
            wide: true,
            ...(props.connect?.open ? { open: true } : {}),
            body: html`${connectForm(props.connect?.picked ?? null, props.connect?.choices ?? serviceChoices(), props.connect?.query ?? "")} ${CLI_FOLD}`,
          })
        : html`<section class="card conn-add">
            <h2>Connect from the command line</h2>
            ${CLI_FOLD}
          </section>`
    }`;
}
