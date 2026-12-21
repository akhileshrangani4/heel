import { ceremonyButton, KEY_ICON } from "./ceremony.ts";
import { type Manage, sharingControls } from "./connection-manage.ts";
import {
  type ConnectionRow,
  type ConnectionsOutcome,
  outcomeNotice,
  providerLabel,
  type ServerDetails,
  statusPill,
  stuckRow,
} from "./connections.ts";
import { confirmDialog } from "./dialog.ts";
import { formatRelative } from "./format.ts";
import { hideGapNote } from "./hide-gap-note.ts";
import { type Html, html } from "./html.ts";
import { type FormTarget, postForm, time } from "./layout.ts";
import { serviceLogo } from "./logos.ts";
import { btn } from "./shadcn/button.ts";

/**
 * One account's own page, `/connections/<name>`: what it is, how it signs
 * in, what it connects to, who can use it, and removing it. Each part is
 * a card; parts that don't apply to the account aren't shown. The list on
 * Connections links here from each row's Manage.
 */

const SERVER_AUTH: Record<Extract<ServerDetails, { transport: "http" }>["auth"], string> = {
  oauth: "You sign in to it (OAuth)",
  key: "A key heel holds",
  none: "None",
};

/** Pure: what the client heel signs in as is called, by who registered it. */
function clientLabel(ownClient: boolean | undefined): string {
  if (ownClient === true) return "Your OAuth app";
  return "Registered as";
}

/** Where an MCP server is and how heel reaches it: what was stored when it was connected. */
function serverDetails(row: ConnectionRow): Html | "" {
  const server = row.server;
  if (server === undefined) return "";
  if (server.transport === "stdio") {
    return html`<dl class="facts">
        <dt>Runs</dt><dd><code class="mono">${[server.command, ...server.args].join(" ")}</code></dd>
        <dt>Where</dt><dd>On heel's host, in a sandbox</dd>
      </dl>`;
  }
  return html`<dl class="facts">
      <dt>URL</dt><dd><code class="mono">${server.url}</code></dd>
      <dt>Sign-in</dt><dd>${SERVER_AUTH[server.auth]}</dd>
      ${server.clientId !== undefined && html`<dt>${clientLabel(server.ownClient)}</dt><dd><code class="mono">${server.clientId}</code></dd>`}
    </dl>`;
}

/** Pure: what the secret field says while it's empty. */
function secretPlaceholder(stored: boolean): string {
  if (stored) return "Stored; leave empty to keep it";
  return "None for a public app";
}

/**
 * The OAuth app a remote MCP account signs in through: heel registering
 * itself, or one its owner registered with the service (for servers with no
 * registration, such as GitHub's). Saving asks for a passkey. The secret
 * field is named `key` so the page sends it only with the signed answer and
 * clears it after, as a pasted key.
 */
function oauthAppForm(row: ConnectionRow, manage: Manage, key: string): Html | "" {
  const server = row.server;
  if (server?.transport !== "http" || server.auth !== "oauth") return "";
  const own = server.ownClient === true;
  let current = "heel registers itself with the server.";
  if (own) current = "It signs in through your own OAuth app.";
  return html`<p class="muted">${current} For a server that won't register heel, register an app with the service, with this redirect URI, and enter it here.</p>
    ${manage.callbackUrl !== undefined && html`<dl class="facts"><dt>Redirect URI</dt><dd><code class="mono">${manage.callbackUrl}</code></dd></dl>`}
    <div id="client-${key}" class="stack-form">
      <div class="row">
        <label for="client-${key}-id">Client id</label>
        <input id="client-${key}-id" name="clientId" autocomplete="off" spellcheck="false" value="${(own && server.clientId) || ""}" />
      </div>
      <div class="row">
        <label for="client-${key}-secret">Client secret</label>
        <input id="client-${key}-secret" name="key" type="password" autocomplete="off" placeholder="${secretPlaceholder(server.clientSecretStored === true)}" />
      </div>
      ${
        server.clientSecretStored === true &&
        html`<div class="row">
          <label for="client-${key}-drop">Public app</label>
          <input id="client-${key}-drop" type="checkbox" name="dropSecret" value="yes" />
        </div>`
      }
      ${ceremonyButton({
        callback: { handler: "manageAccount" },
        intent: "manage-account",
        label: "Save",
        icon: KEY_ICON,
        tone: "secondary",
        binding: { op: "client", alias: row.alias },
        optionsFrom: `client-${key}`,
      })}
    </div>
    ${own && html`<p class="muted">Or stop using your app, and let heel register itself with the server:</p>`}
    ${
      own &&
      ceremonyButton({
        callback: { handler: "manageAccount" },
        intent: "manage-account",
        label: "Let heel register itself",
        icon: KEY_ICON,
        tone: "secondary",
        binding: { op: "client", alias: row.alias, clientId: "" },
      })
    }`;
}

/**
 * Signing a ready account in again: to switch the account it uses, or to
 * replace a sign-in. An account that isn't ready has its Sign in button on
 * its row instead.
 */
function signInAgain(row: ConnectionRow, signInForm: FormTarget): Html | "" {
  if (!row.signsIn || row.status !== "active") return "";
  return html`<p class="muted">Sign in again to use another account, or to renew access.</p>
    ${postForm(
      signInForm,
      { alias: row.alias },
      html`<button type="submit" class="${btn("outline", "sm")}">Sign in again</button>`,
    )}`;
}

/** The sign-in card: who it's signed in as, and signing in (again); a key account's key. */
function signInCard(row: ConnectionRow, manage: Manage, signInForm: FormTarget): Html | "" {
  const key = "acct";
  if (row.holdsKey === true) {
    return html`<section class="card acct-card">
      <h2>Key</h2>
      <p class="muted">heel holds this account's key and never shows it. Paste a new one to replace it.</p>
      <div id="rekey-${key}" class="stack-form">
        <div class="row">
          <label for="rekey-${key}-key">New key</label>
          <input id="rekey-${key}-key" name="key" type="password" autocomplete="off" />
        </div>
        ${ceremonyButton({
          callback: { handler: "manageAccount" },
          intent: "manage-account",
          label: "Replace",
          icon: KEY_ICON,
          tone: "secondary",
          binding: { op: "rekey", alias: row.alias },
          optionsFrom: `rekey-${key}`,
        })}
      </div>
    </section>`;
  }
  if (!row.signsIn) return "";
  let who: { email: string; at: Date } | undefined;
  if (row.server?.transport === "http") who = row.server.signedInAs;
  return html`<section class="card acct-card">
    <h2>Sign-in</h2>
    ${who !== undefined && html`<dl class="facts"><dt>Signed in as</dt><dd>${who.email}</dd><dt>Signed in</dt><dd>${time(who.at)}</dd></dl>`}
    ${signInAgain(row, signInForm)}
    ${row.status !== "active" && postForm(signInForm, { alias: row.alias }, html`<button type="submit" class="${btn("default", "sm")}">Sign in</button>`)}
  </section>`;
}

function card(title: string, body: Html | ""): Html | "" {
  if (body === "") return "";
  return html`<section class="card acct-card"><h2>${title}</h2>${body}</section>`;
}

export interface AccountPageProps {
  row: ConnectionRow;
  manage: Manage;
  signInForm: FormTarget;
  outcome: ConnectionsOutcome;
  now: Date;
}

export function accountPage(props: AccountPageProps): Html {
  const { row, manage, signInForm } = props;
  let used = "Not used yet";
  if (row.lastUsedAt != null) used = `Used ${formatRelative(row.lastUsedAt, props.now)}`;
  return html`<div class="acct"><p class="acct-crumbs muted"><a href="/connections">Connections</a> / <span class="mono">${row.alias}</span></p>
    <div class="acct-head">
      <span class="conn-icon">${serviceLogo(row.provider, row.alias)}</span>
      <div class="acct-id">
        <h1 class="mono">${row.alias}</h1>
        <p class="muted">${providerLabel(row.provider)} · ${used}</p>
      </div>
      <div class="acct-status">${statusPill(row)}</div>
    </div>
    ${outcomeNotice(props.outcome)}
    ${stuckRow(row)}
    ${hideGapNote(row.unhideable ?? [])}
    ${signInCard(row, manage, signInForm)}
    ${card("Server", serverDetails(row))}
    ${card("OAuth app", oauthAppForm(row, manage, "acct"))}
    <section class="card acct-card">${sharingControls(row, manage, "acct")}</section>
    <section class="card acct-card acct-danger">
      <h2>Remove</h2>
      <p class="muted">Removing ${row.alias} deletes what heel holds for it. Agents can't use it after.</p>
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
    </section></div>`;
}
