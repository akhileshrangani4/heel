import type { SignInSetup } from "../../definitions/sign-in-setup.ts";
import type { AccountStatus } from "../../store/directory.ts";
import { connectForm } from "./connect-form.ts";
import { dialog, dialogTrigger } from "./dialog.ts";
import { formatRelative, middle, plural } from "./format.ts";
import { hideGapNote } from "./hide-gap-note.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_DOWN } from "./icons.ts";
import { badge, type FormTarget, notice, postForm, time } from "./layout.ts";
import { serviceLogo } from "./logos.ts";
import { type ServiceChoice, serviceChoices } from "./service-choices.ts";
import { btn } from "./shadcn/button.ts";
import { stuckLine } from "./sign-in-failure.ts";

export interface ConnectionRow {
  alias: string;
  provider: string;
  status: AccountStatus;
  /** The server wants OAuth sign-in, done from this page. */
  signsIn: boolean;
  /** It signs in through an OAuth client heel.yaml doesn't have yet. */
  setup: SignInSetup | null;
  /** Why its last sign-in failed, when trying again won't fix it (FailedSignIn's reason). */
  signInStuck?: string;
  /** It holds an API key (not a sign-in), which can be replaced here. */
  holdsKey?: boolean;
  /** When heel last decided a call on it, from the audit log; null if never. */
  lastUsedAt?: Date | null;
  /** Who else may use it, and who decides its asks, by name. */
  sharing?: {
    sharedWith: readonly { user?: string; group?: string }[];
    approvers: readonly { user?: string; group?: string; repo?: string }[];
  };
  /** Operations the owner's hide entries can't reach into (I-46). */
  unhideable?: readonly string[];
  /** The logo heel stored for it, as a same-origin URL; the letter square without one. */
  icon?: string;
  /** For an MCP server: where it is and how heel signs in to it. Never a secret. */
  server?: ServerDetails;
}

/** What heel stored when an MCP server was connected, shown in its Manage panel. */
export type ServerDetails =
  | {
      transport: "http";
      url: string;
      /** How heel gets in: the owner signs in (OAuth), a key heel holds, or nothing. */
      auth: "oauth" | "key" | "none";
      /**
       * The client id heel signs in as: what the server registered heel as
       * (absent until the first sign-in), or an OAuth app the owner
       * registered with the service themselves (`ownClient`).
       */
      clientId?: string;
      ownClient?: boolean;
      /** The own app has a secret in the vault. Only whether: never the secret. */
      clientSecretStored?: boolean;
      /** Whose account the last sign-in was, when the server said (OpenID Connect), and when. */
      signedInAs?: { email: string; at: Date };
    }
  | { transport: "stdio"; command: string; args: readonly string[] };

/** Why the last sign-in failed for good, as the row's own line, while the account still needs signing in. */
export function stuckRow(row: ConnectionRow): Html | "" {
  if (row.signInStuck === undefined || row.status === "active") return "";
  return html`<p class="conn-step conn-hint">
    <span class="muted">${stuckLine(row.signInStuck)}</span>
  </p>`;
}

export type ConnectionsOutcome =
  | { kind: "none" }
  | { kind: "connected"; alias: string }
  | { kind: "failed"; alias: string; message: string }
  | {
      kind: "added" | "rekeyed" | "removed" | "sharing" | "client";
      alias: string;
      unchecked: boolean;
    };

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
    /** The redirect URI an owner registers their own OAuth app with. */
    callbackUrl?: string;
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

export function outcomeNotice(outcome: ConnectionsOutcome): Html | "" {
  switch (outcome.kind) {
    case "none":
      return "";
    case "connected":
      return notice("ok", html`<p>Signed in to <strong>${outcome.alias}</strong>.</p>`);
    case "failed":
      return notice(
        "error",
        html`<p><strong>Signing in${outcome.alias !== "" && html` to ${outcome.alias}`} didn't work.</strong> ${outcome.message}</p>`,
      );
    case "added":
    case "rekeyed": {
      const said = keySaved(outcome.kind, outcome.alias);
      return notice(
        "ok",
        html`<p>${said}${outcome.unchecked && " heel couldn't check the key."}</p>`,
      );
    }
    case "client":
      return notice(
        "ok",
        html`<p>Changed how <strong>${outcome.alias}</strong> signs in. Sign in to finish.</p>`,
      );
    case "sharing":
      return notice("ok", html`<p>Updated sharing for <strong>${outcome.alias}</strong>.</p>`);
    case "removed":
      return notice("info", html`<p>Removed <strong>${outcome.alias}</strong> and its key.</p>`);
  }
}

/** lucide's plug, for the empty state. */
const PLUG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/></svg>`;

/** The commands that do the same from the machine heel runs on. */
const CLI_FOLD = html`<details class="connect-cli">
  <summary>From the command line${trusted(CHEVRON_DOWN)}</summary>
  <p class="muted">On heel's machine.</p>
  <pre class="args">heel connect github --as github --credential-stdin
heel connect gmail --as gmail-work
heel connect mcp --as notes --url https://notes.example.com/mcp</pre>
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
  const exact = known[provider];
  if (exact !== undefined) return exact;
  const prefix = provider.split(":")[0] ?? provider;
  if (prefix === "cli") return "CLI";
  return known[prefix] ?? provider;
}

function keySaved(kind: string, alias: string): Html {
  if (kind === "added") return html`Connected <strong>${alias}</strong>.`;
  return html`Replaced <strong>${alias}</strong>'s key.`;
}

/**
 * The one next step a row shows, or nothing when the account is ready and
 * needs none: a sign-in button (on the right of the row) or a hint to set
 * something up first (a muted line under the name). A ready account signs
 * in again from its Manage panel instead: on the row, the button would
 * read as something to do.
 */
function nextStep(
  row: ConnectionRow,
  signInForm: FormTarget,
): { kind: "action" | "hint"; html: Html } | null {
  const ready = row.status === "active";
  // A client to configure matters only to an account that still has to sign in.
  if (row.setup !== null && !ready) return { kind: "hint", html: setupNeeded(row.setup) };
  if (row.signsIn && row.setup === null && !ready) {
    return {
      kind: "action",
      html: postForm(
        signInForm,
        { alias: row.alias },
        html`<button type="submit" class="${btn("default", "sm")}">Sign in</button>`,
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
export function statusPill(row: ConnectionRow): Html {
  if (row.status === "active") return badge("Ready", "ok");
  if (row.setup !== null) return badge("Set up first", "warn");
  if (row.status === "sign_in_needed") return badge("Needs sign-in", "warn");
  if (row.signsIn) return badge("Sign-in expired", "warn");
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
  const canAdd = props.manage !== undefined;
  const addButton =
    canAdd && dialogTrigger({ dialogId: "connect-another", label: "Add connection" });
  return html`<div class="conn-page-head">
      <div>
        <h1>Connections</h1>
      </div>
      ${addButton}
    </div>
    ${outcomeNotice(props.outcome)}
    ${accountList(props, now, canAdd)}
    ${addSection(props, canAdd)}`;
}

function accountList(props: ConnectionsProps, now: Date, canAdd: boolean): Html {
  if (props.rows.length === 0) {
    return html`<div class="req-empty conn-empty">
            <span class="req-empty-icon conn-empty-icon">${trusted(PLUG)}</span>
            <p class="req-empty-title">No accounts yet</p>
            ${firstAccountHint(canAdd)}
          </div>`;
  }
  const waiting = props.rows.filter((row) => row.status !== "active").length;
  return html`<section class="conn-table" aria-labelledby="conn-count">
            <p class="conn-table-head" id="conn-count">
              ${plural(props.rows.length, "account")}${needYou(waiting)}
            </p>
            <ul class="conn-rows" aria-label="Your accounts">
              ${props.rows.map((row) => {
                const step = nextStep(row, props.signInForm);
                return html`<li class="conn" data-alias="${row.alias}" data-status="${row.status}">
                  <div class="conn-main">
                    <span class="conn-icon">${serviceLogo(row.provider, row.alias, row.icon)}</span>
                    <div class="conn-id">
                      <h2 class="conn-name mono" title="${row.alias}">${middle(row.alias)}</h2>
                      <p class="muted conn-kind">${providerLabel(row.provider)} · ${lastUsed(row, now)}</p>
                      ${step?.kind === "hint" && html`<p class="conn-step conn-hint">${step.html}</p>`}
                      ${stuckRow(row)}
                      ${hideGapNote(row.unhideable ?? [])}
                    </div>
                    <div class="conn-status">${statusPill(row)}</div>
                    <div class="conn-actions">
                      ${step?.kind === "action" && html`<div class="conn-step">${step.html}</div>`}
                      ${props.manage !== undefined && html`<a class="${btn("ghost", "sm")}" href="/connections/${encodeURIComponent(row.alias)}">Manage<span class="visually-hidden"> ${row.alias}</span></a>`}
                    </div>
                  </div>
                </li>`;
              })}
            </ul>
          </section>`;
}

function firstAccountHint(canAdd: boolean): Html {
  if (canAdd) {
    return dialogTrigger({
      dialogId: "connect-another",
      label: "Add connection",
      className: btn("outline", "sm"),
    });
  }
  return html`<p class="muted">From the command line: <code>heel connect &lt;service&gt; --as &lt;name&gt;</code></p>`;
}

/** `, 1 needs you` or `, 3 need you`; nothing when every account is ready. */
function needYou(waiting: number): string {
  if (waiting === 0) return "";
  if (waiting === 1) return ", 1 needs you";
  return `, ${waiting} need you`;
}

/** Adding a connection: the dialog for someone who can, the command line for everyone else. */
function addSection(props: ConnectionsProps, canAdd: boolean): Html {
  if (!canAdd) {
    return html`<section class="card conn-add">
            <h2>Connect from the command line</h2>
            ${CLI_FOLD}
          </section>`;
  }
  return dialog({
    id: "connect-another",
    title: "Add a connection",
    wide: true,
    ...(props.connect?.open === true && { open: true }),
    body: html`${connectForm(props.connect?.picked ?? null, props.connect?.choices ?? serviceChoices(), props.connect?.query ?? "")} ${CLI_FOLD}`,
  });
}
