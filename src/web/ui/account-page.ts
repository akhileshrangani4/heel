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
import { formatRelative } from "./format.ts";
import { hideGapNote } from "./hide-gap-note.ts";
import { type Child, type Html, html, trusted } from "./html.ts";
import { CHEVRON_LEFT } from "./icons.ts";
import { type FormTarget, notice, postForm, time } from "./layout.ts";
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

type HttpServer = Extract<ServerDetails, { transport: "http" }>;

const SERVER_AUTH: Record<HttpServer["auth"], string> = {
  oauth: "OAuth: you sign in on the server's page",
  key: "A key heel holds",
  none: "None",
};

/** A value to read and copy: a URL, a client id, a command. */
function copyField(id: string, value: string): Html {
  return html`<span class="set-copy"><code id="${id}" class="mono">${value}</code><button type="button" class="${btn("ghost", "sm")}" data-heel-copy="${id}">Copy</button></span>`;
}

/** One label and its value on the details grid. */
function fact(label: string, value: Child): Html {
  return html`<dt>${label}</dt><dd>${value}</dd>`;
}

/** Who it's signed in as, the server and how heel gets in: what heel stored, never a secret. */
function detailsCard(row: ConnectionRow, now: Date): Html {
  const server = row.server;
  let used: Child = "Not used yet";
  if (row.lastUsedAt != null) {
    used = html`${formatRelative(row.lastUsedAt, now)} <span class="muted">(${time(row.lastUsedAt)})</span>`;
  }
  let facts: Html = html`${fact("Service", providerLabel(row.provider))}`;
  if (server?.transport === "stdio") {
    facts = html`${fact("Runs", copyField("acct-command", [server.command, ...server.args].join(" ")))}
      ${fact("Where", "On heel's host, in a sandbox")}`;
  }
  if (server?.transport === "http") {
    let clientLabel = "Registered as";
    if (server.ownClient === true) clientLabel = "Your OAuth app";
    facts = html`${
      server.signedInAs !== undefined &&
      html`${fact("Signed in as", server.signedInAs.email)}${fact("Signed in", time(server.signedInAs.at))}`
    }
      ${fact("Server", copyField("acct-url", server.url))}
      ${fact("Sign-in", SERVER_AUTH[server.auth])}
      ${server.clientId !== undefined && fact(clientLabel, copyField("acct-client", server.clientId))}`;
  }
  return html`<section class="set-card">
    <div class="set-body">
      <h2>Details</h2>
      <dl class="set-facts">${facts}${fact("Last used", used)}</dl>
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
      <p class="set-desc">heel never shows the key. Paste a new one to replace it.</p>
      <div class="set-field">
        <label class="set-label" for="rekey-acct-key">New key</label>
        <input id="rekey-acct-key" name="key" type="password" autocomplete="off" />
      </div>
    </div>
    <div class="set-foot">
      <p class="muted">heel checks the key with the service before it keeps it.</p>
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
function stuckNotice(row: ConnectionRow): Html | "" {
  if (row.status === "active") return "";
  if (row.setup !== null) return notice("warn", html`<p>${setupNeeded(row.setup)}</p>`);
  if (row.signInStuck === undefined) return "";
  return notice("warn", html`<p>${stuckLine(row.signInStuck)}</p>`);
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

/** Pure: the line under the account's name: its service, and whose it is when the server said. */
function subtitle(row: ConnectionRow): string {
  const service = providerLabel(row.provider);
  if (row.server?.transport === "http" && row.server.signedInAs !== undefined) {
    return `${service} · ${row.server.signedInAs.email}`;
  }
  return service;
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
        <h1 class="mono">${row.alias}</h1>
        <p class="muted">${subtitle(row)}</p>
      </div>
      <div class="acct-side">${statusPill(row)}${headerAction(row, props.signInForm)}</div>
    </header>
    ${outcomeNotice(props.outcome)}
    ${stuckNotice(row)}
    ${hideGapNote(row.unhideable ?? [])}
    ${detailsCard(row, props.now)}
    ${keyCard(row)}
    ${oauthAppCard(row, manage)}
    ${accessCard(row, manage, "acct")}
    ${approversCard(row, manage, "acct")}
    <section class="set-card set-danger">
      <div class="set-body">
        <h2>Remove</h2>
        <p class="set-desc">Deletes what heel holds for ${row.alias}. Agents can't use it after, and its rules stop matching anything.</p>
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
