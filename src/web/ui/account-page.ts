import { NO_CLIENT_REGISTRATION } from "../../definitions/mcp/upstream-sign-ins.ts";
import { ceremonyButton } from "./ceremony.ts";
import { accessCard, approversCard, type Manage } from "./connection-manage.ts";
import {
  type ConnectionRow,
  type ConnectionsOutcome,
  outcomeNotice,
  providerLabel,
  type ServerDetails,
  setupNeeded,
  statusPill,
} from "./connections.ts";
import { confirmDialog } from "./dialog.ts";
import { formatRelative, middle } from "./format.ts";
import { hideGapNote } from "./hide-gap-note.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_LEFT } from "./icons.ts";
import { type FormTarget, notice, postForm } from "./layout.ts";
import { serviceLogo } from "./logos.ts";
import { btn } from "./shadcn/button.ts";
import { stuckLine } from "./sign-in-failure.ts";

/**
 * One account's own page, `/connections/<name>`, laid out as settings
 * cards (taste/vercel): a header with what the account is and its one main
 * action, then a card per part. A card has a title and a line on what it's
 * for, its fields on one grid, and a footer bar with its button. Parts that
 * don't apply to the account aren't shown.
 */

/** A value to read and copy: a URL, a client id, a command. */
function copyField(id: string, value: string): Html {
  return html`<span class="set-copy"><code id="${id}" class="mono">${value}</code><button type="button" class="${btn("ghost", "sm")}" data-heel-copy="${id}">Copy</button></span>`;
}

/** Pure: a remote server's URL, or the command a local one runs. */
function serverValue(server: ServerDetails): Html {
  if (server.transport === "http") return copyField("acct-url", server.url);
  return copyField("acct-command", [server.command, ...server.args].join(" "));
}

/** Where the account's server is. */
function serverCard(row: ConnectionRow): Html | "" {
  const server = row.server;
  if (server === undefined) return "";
  return html`<section class="set-card">
    <div class="set-body">
      <h2>Server</h2>
      <div class="set-field">${serverValue(server)}</div>
    </div>
  </section>`;
}

/** Pure: what the secret field says while it's empty. */
function secretPlaceholder(stored: boolean): string {
  if (stored) return "Stored. Leave empty to keep it";
  return "None for a public app";
}

/**
 * The OAuth app a remote MCP account signs in through: heel registering
 * itself, or one its owner registered with the service (for servers with no
 * registration, such as GitHub's). The secret field is named `key` so the
 * page sends it only with the signed answer and clears it after.
 */
function oauthAppCard(row: ConnectionRow, manage: Manage): Html | "" {
  const server = row.server;
  if (server?.transport !== "http" || server.auth !== "oauth") return "";
  const own = server.ownClient === true;
  const stored = server.clientSecretStored === true;
  let current = "";
  if (own) current = "Signs in through your own app. ";
  return html`<section id="client-acct" class="set-card">
    <div class="set-body">
      <h2>OAuth app</h2>
      <p class="set-desc">${current}For servers that won't register heel: register an app with this redirect URI.</p>
      ${manage.callbackUrl !== undefined && html`<div class="set-field"><span class="set-label">Redirect URI</span>${copyField("acct-redirect", manage.callbackUrl)}</div>`}
      <div class="set-field">
        <label class="set-label" for="client-acct-id">Client id</label>
        <input id="client-acct-id" name="clientId" autocomplete="off" spellcheck="false" value="${(own && server.clientId) || ""}" />
      </div>
      <div class="set-field">
        <label class="set-label" for="client-acct-secret">Client secret</label>
        <input id="client-acct-secret" name="key" type="password" autocomplete="off" placeholder="${secretPlaceholder(stored)}" />
      </div>
      ${
        stored &&
        html`<div class="set-row set-row-flush">
          <label for="client-acct-drop">Public app <span class="muted">(drops the stored secret)</span></label>
          <input id="client-acct-drop" class="ui-toggle" type="checkbox" role="switch" name="dropSecret" value="yes" />
        </div>`
      }
      ${
        own &&
        html`<div class="set-row set-row-flush">
          <span class="muted">Or go back to heel registering itself.</span>
          ${ceremonyButton({
            callback: { handler: "manageAccount" },
            intent: "manage-account",
            label: "Use heel's registration",
            tone: "secondary",
            binding: { op: "client", alias: row.alias, clientId: "" },
          })}
        </div>`
      }
    </div>
    <div class="set-foot">
      <p class="muted">A new app needs signing in again.</p>
      ${ceremonyButton({
        callback: { handler: "manageAccount" },
        intent: "manage-account",
        label: "Save",
        tone: "primary",
        binding: { op: "client", alias: row.alias },
        optionsFrom: "client-acct",
      })}
    </div>
  </section>`;
}

/** A key account's key: never shown, replaced with a passkey. */
function keyCard(row: ConnectionRow): Html | "" {
  if (row.holdsKey !== true) return "";
  return html`<section id="key" class="set-card">
    <div id="rekey-acct" class="set-body">
      <h2>Key</h2>
      <p class="set-desc">heel never shows it. Paste a new one to replace it.</p>
      <div class="set-field">
        <label class="set-label" for="rekey-acct-key">New key</label>
        <input id="rekey-acct-key" name="key" type="password" autocomplete="off" />
      </div>
    </div>
    <div class="set-foot">
      <p class="muted">Checked with the service first.</p>
      ${ceremonyButton({
        callback: { handler: "manageAccount" },
        intent: "manage-account",
        label: "Replace key",
        tone: "primary",
        binding: { op: "rekey", alias: row.alias },
        optionsFrom: "rekey-acct",
      })}
    </div>
  </section>`;
}

/** Why the last sign-in failed for good, while the account still needs signing in. */
function stuckNotice(row: ConnectionRow, manage: Manage): Html | "" {
  if (row.status === "active") return "";
  if (row.setup !== null) return notice("warn", html`<p>${setupNeeded(row.setup)}</p>`);
  if (row.signInStuck === undefined) return "";
  if (row.signInStuck === NO_CLIENT_REGISTRATION && row.server?.transport === "http") {
    return notice(
      "warn",
      html`<div class="acct-notice-row">
        <p>${stuckLine(row.signInStuck)}</p>
        <button type="button" class="${btn("outline", "sm")}" data-heel-copy="acct-agent-prompt">Copy prompt for your agent</button>
      </div>
      <pre id="acct-agent-prompt" hidden>${agentPrompt(row.alias, row.server.url, manage.callbackUrl)}</pre>`,
    );
  }
  return notice("warn", html`<p>${stuckLine(row.signInStuck)}</p>`);
}

/**
 * Pure: what the owner pastes into an agent so it can walk them through
 * registering an OAuth app. No secret is in it, and it tells the agent the
 * secret goes into heel's page and nowhere else.
 */
export function agentPrompt(
  alias: string,
  serverUrl: string,
  callbackUrl: string | undefined,
): string {
  let page = `the "${alias}" page on heel's Connections`;
  let redirect = "heel's OAuth app redirect URI (shown on that page)";
  if (callbackUrl !== undefined) {
    page = new URL(`/connections/${encodeURIComponent(alias)}`, callbackUrl).toString();
    redirect = callbackUrl;
  }
  return [
    `Help me register an OAuth app so heel can sign in to the MCP server at ${serverUrl}. It only signs in apps registered with it ahead of time.`,
    "",
    "1. Find where this service lets me create an OAuth app (usually its developer settings), and send me the link.",
    `2. Tell me what to fill in: name it "heel", and set the redirect (callback) URL to exactly ${redirect}`,
    "3. When I've created it, remind me to enter its client id, and its client secret if it has one, under OAuth app at",
    `   ${page}`,
    "   then select Sign in there.",
    "",
    "Don't ask me to paste the client secret to you or anywhere but that page.",
  ].join("\n");
}

/** The header's one action: Sign in when it needs it, Sign in again when it's ready. */
function headerAction(row: ConnectionRow, signInForm: FormTarget): Html | "" {
  if (!row.signsIn || row.setup !== null) return "";
  if (row.status === "active") {
    return postForm(
      signInForm,
      { alias: row.alias },
      html`<button type="submit" class="${btn("outline", "sm")}" title="Use another account, or renew access">Sign in again</button>`,
    );
  }
  return postForm(
    signInForm,
    { alias: row.alias },
    html`<button type="submit" class="${btn("default", "sm")}">Sign in</button>`,
  );
}

/**
 * The account's name as the page's heading. A long one is shortened in the
 * middle, with a button that shows it whole (no clipping, I-57).
 */
function accountName(alias: string): Html {
  const short = middle(alias, 10, 8);
  if (short === alias) return html`<h1 class="mono">${alias}</h1>`;
  return html`<details class="acct-name">
    <summary><h1 class="mono" title="${alias}"><span class="when-closed">${short}</span><span class="when-open">${alias}</span></h1><span class="acct-name-toggle"><span class="when-closed">Show full name</span><span class="when-open">Hide full name</span></span></summary>
  </details>`;
}

/** Pure: the line under the account's name: its service, and whose it is when the server said. */
function subtitle(row: ConnectionRow, now: Date): string {
  const parts = [providerLabel(row.provider)];
  if (row.server?.transport === "http" && row.server.signedInAs !== undefined) {
    parts.push(row.server.signedInAs.email);
  }
  if (row.lastUsedAt == null) parts.push("Not used yet");
  else parts.push(`Used ${formatRelative(row.lastUsedAt, now)}`);
  return parts.join(" · ");
}

export interface AccountPageProps {
  row: ConnectionRow;
  manage: Manage;
  signInForm: FormTarget;
  outcome: ConnectionsOutcome;
  now: Date;
}

export function accountPage(props: AccountPageProps): Html {
  const { row, manage } = props;
  return html`<div class="acct">
    <a class="acct-back" href="/connections">${trusted(CHEVRON_LEFT)}Connections</a>
    <header class="acct-head">
      <span class="conn-icon acct-logo">${serviceLogo(row.provider, row.alias, row.icon)}</span>
      <div class="acct-id">
        ${accountName(row.alias)}
        <p class="muted">${subtitle(row, props.now)}</p>
      </div>
      <div class="acct-side">${statusPill(row)}${headerAction(row, props.signInForm)}</div>
    </header>
    ${outcomeNotice(props.outcome)}
    ${stuckNotice(row, manage)}
    ${hideGapNote(row.unhideable ?? [])}
    ${serverCard(row)}
    ${keyCard(row)}
    ${oauthAppCard(row, manage)}
    ${accessCard(row, manage, "acct")}
    ${approversCard(row, manage, "acct")}
    <section class="set-card set-danger">
      <div class="set-body">
        <h2>Remove</h2>
        <p class="set-desc">Deletes its key. Agents can't use it after.</p>
      </div>
      <div class="set-foot">
        <p class="muted">This can't be undone.</p>
        ${confirmDialog({
          id: "remove-acct-dialog",
          label: `Remove ${row.alias}`,
          title: `Remove ${row.alias}?`,
          description: "Its key is deleted and agents can't use it.",
          target: {
            action: `/connections/${encodeURIComponent(row.alias)}/remove`,
            csrfToken: manage.csrfToken,
          },
          confirmLabel: "Remove",
        })}
      </div>
    </section>
  </div>`;
}
