import { ceremonyButton, KEY_ICON } from "./ceremony.ts";
import type { ConnectionRow, ConnectionsProps, ServerDetails } from "./connections.ts";
import { confirmDialog } from "./dialog.ts";
import { sentenceCase } from "./format.ts";
import { flag, type Html, html, trusted } from "./html.ts";
import { ELLIPSIS } from "./icons.ts";
import { type FormTarget, postForm, time } from "./layout.ts";
import { btn } from "./shadcn/button.ts";

type Manage = NonNullable<ConnectionsProps["manage"]>;
type Approver = NonNullable<ConnectionRow["sharing"]>["approvers"][number];

function principalName(p: { user?: string; group?: string }, first: boolean): string {
  if (p.user !== undefined) return p.user;
  const group = `the ${p.group ?? "?"} group`;
  if (first) return sentenceCase(group);
  return group;
}

function principalKind(p: { group?: string }): "user" | "group" {
  if (p.group === undefined) return "user";
  return "group";
}

/** Who else may use an account, and who decides its asks. */
function sharingControls(row: ConnectionRow, manage: Manage, key: string): Html {
  const people = manage.people ?? [];
  const sharing = row.sharing ?? { sharedWith: [], approvers: [] };
  if (people.length === 0 && manage.groups !== true && sharing.sharedWith.length === 0) {
    return html`<p class="muted">Only you can use it.</p>`;
  }
  const general = sharing.approvers.filter((a) => a.repo === undefined);
  const byRepo = sharing.approvers.filter((a) => a.repo !== undefined);
  const repos = [...new Set(byRepo.flatMap((a) => a.repo ?? []))];
  return html`<h3>Who can use it</h3>
    <ul class="plain-list">
      <li>You (owner)</li>
      ${sharing.sharedWith.map(
        (p) => html`<li>${principalName(p, true)}
          ${postForm(
            {
              action: `/connections/${encodeURIComponent(row.alias)}/unshare`,
              csrfToken: manage.csrfToken,
            },
            { kind: principalKind(p), name: p.user ?? p.group ?? "" },
            html`<button type="submit" class="${btn("outline", "sm")}">Stop sharing</button>`,
          )}
        </li>`,
      )}
    </ul>
    <div id="share-${key}" class="stack-form">
      <input type="hidden" name="op" value="share" />
      ${shareKind(key, manage.groups === true)}
      <div class="row">
        <label for="share-${key}-person">Person</label>
        <select id="share-${key}-person" name="person">
          ${people.map((name) => html`<option value="${name}">${name}</option>`)}
        </select>
      </div>
      ${ceremonyButton({
        callback: { handler: "manageAccount" },
        intent: "manage-account",
        label: "Share",
        icon: KEY_ICON,
        tone: "secondary",
        binding: { alias: row.alias },
        optionsFrom: `share-${key}`,
      })}
    </div>
    <h3>Who approves</h3>
    <p class="muted">${whoApproves(general)}${repos
      .map(
        (repo) =>
          ` For ${repo}: ${byRepo
            .filter((a) => a.repo === repo)
            .map((p) => principalName(p, false))
            .join(", ")}.`,
      )
      .join("")}</p>
    ${approverForms(row, manage, key, general, byRepo, repos)}`;
}

/** With groups on, a person or a group; otherwise always a person. */
function shareKind(key: string, groups: boolean): Html {
  if (!groups) return html`<input type="hidden" name="kind" value="user" />`;
  return html`<div class="row">
              <label for="share-${key}-kind">Share with</label>
              <select id="share-${key}-kind" name="kind">
                <option value="user">A person</option>
                <option value="group">A group</option>
              </select>
            </div>
            <div class="row">
              <label for="share-${key}-group">Group</label>
              <input id="share-${key}-group" name="group" maxlength="256" autocomplete="off" />
            </div>`;
}

function whoApproves(general: readonly Approver[]): string {
  if (general.length === 0) return "You do.";
  return `${general.map((p, i) => principalName(p, i === 0)).join(", ")}, instead of you.`;
}

/** Admins name approvers for every call, each repo, and a new repo on GitHub; owners only see them. */
function approverForms(
  row: ConnectionRow,
  manage: Manage,
  key: string,
  general: readonly Approver[],
  byRepo: readonly Approver[],
  repos: readonly string[],
): Html {
  if (manage.admin !== true) {
    return html`<p class="muted">An admin sets approvers.</p>`;
  }
  const isGitHub = row.provider === "github" || row.provider === "cli:gh";
  return html`${approversForm(row, manage, `${key}-all`, null, general)}
          ${repos.map((repo, i) =>
            approversForm(
              row,
              manage,
              `${key}-r${String(i)}`,
              repo,
              byRepo.filter((a) => a.repo === repo),
            ),
          )}
          ${isGitHub && approversForm(row, manage, `${key}-new`, "", [])}`;
}

/** What one approvers form covers, and what naming nobody there means. */
function scopeWords(repo: string | null): { title: string; note: string } {
  if (repo === null) {
    return { title: "For every call", note: "Nobody named: the owner decides." };
  }
  if (repo === "") {
    return {
      title: "For one repo",
      note: "Replaces that repo's approvers.",
    };
  }
  return {
    title: `For ${repo} only`,
    note: "Nobody named: the approvers for every call decide.",
  };
}

/** A new repo is typed in; a named one rides along hidden. */
function repoField(id: string, repo: string | null): Html {
  if (repo === "") {
    return html`<input type="hidden" name="scope" value="repo" />
          <div class="row">
            <label for="approvers-${id}-repo">Repo</label>
            <input id="approvers-${id}-repo" name="repo" placeholder="owner/name" autocomplete="off" />
          </div>`;
  }
  return html`<input type="hidden" name="repo" value="${repo ?? ""}" />`;
}

/**
 * Approvers for one scope: every call (`repo` null), one repo already named,
 * or a new repo (`""`). Each form starts from that scope's own approvers,
 * since saving replaces exactly that scope.
 */
function approversForm(
  row: ConnectionRow,
  manage: Manage,
  id: string,
  repo: string | null,
  current: readonly { user?: string; group?: string }[],
): Html {
  const people = manage.people ?? [];
  const groups = current.flatMap((a) => a.group ?? []);
  const words = scopeWords(repo);
  return html`<div id="approvers-${id}" class="stack-form approvers-form">
    <p class="muted"><strong>${words.title}</strong></p>
    <input type="hidden" name="op" value="approvers" />
    ${repoField(id, repo)}
    ${people.map(
      (name, i) => html`<div class="row">
        <label for="approvers-${id}-${String(i)}">${name}</label>
        <input id="approvers-${id}-${String(i)}" type="checkbox" name="user:${name}"${flag(
          "checked",
          current.some((a) => a.user === name),
        )} />
      </div>`,
    )}
    ${
      manage.groups === true &&
      html`<div class="row">
            <label for="approvers-${id}-groups">Groups (one per line)</label>
            <textarea id="approvers-${id}-groups" name="groups" rows="2" spellcheck="false">
${groups.join("\n")}</textarea>
          </div>`
    }
    <p class="muted">${words.note}</p>
    ${ceremonyButton({
      callback: { handler: "manageAccount" },
      intent: "manage-account",
      label: "Save",
      icon: KEY_ICON,
      tone: "secondary",
      binding: { alias: row.alias },
      optionsFrom: `approvers-${id}`,
    })}
  </div>`;
}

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
    return html`<h3>Server</h3>
      <dl class="facts">
        <dt>Runs</dt><dd><code class="mono">${[server.command, ...server.args].join(" ")}</code></dd>
        <dt>Where</dt><dd>On heel's host, in a sandbox</dd>
      </dl>`;
  }
  return html`<h3>Server</h3>
    <dl class="facts">
      <dt>URL</dt><dd><code class="mono">${server.url}</code></dd>
      <dt>Sign-in</dt><dd>${SERVER_AUTH[server.auth]}</dd>
      ${server.clientId !== undefined && html`<dt>${clientLabel(server.ownClient)}</dt><dd><code class="mono">${server.clientId}</code></dd>`}
      ${server.signedInAs !== undefined && html`<dt>Signed in as</dt><dd>${server.signedInAs.email}</dd><dt>Signed in</dt><dd>${time(server.signedInAs.at)}</dd>`}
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
  return html`<h3>OAuth app</h3>
    <p class="muted">${current} For a server that won't register heel, register an app with the service, with this redirect URI, and enter it here.</p>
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
  return html`<h3>Sign in</h3>
    <p class="muted">Sign in again to use another account, or to renew access.</p>
    ${postForm(
      signInForm,
      { alias: row.alias },
      html`<button type="submit" class="${btn("outline", "sm")}">Sign in again</button>`,
    )}`;
}

export function rowControls(
  row: ConnectionRow,
  manage: Manage,
  index: number,
  signInForm: FormTarget,
): Html {
  const { csrfToken } = manage;
  // By row, not by name: no two names can make the same id.
  const key = `row${String(index)}`;
  return html`<details class="conn-manage">
    <summary class="${btn("ghost", "icon-sm")}" title="Manage ${row.alias}"><span class="visually-hidden">Manage ${row.alias}</span>${trusted(ELLIPSIS)}</summary>
    <div class="conn-manage-panel">
    <p class="conn-manage-title">Manage <span class="mono">${row.alias}</span></p>
    ${serverDetails(row)}
    ${signInAgain(row, signInForm)}
    ${oauthAppForm(row, manage, key)}
    ${
      row.holdsKey === true &&
      html`<div id="rekey-${key}" class="stack-form">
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
          </div>`
    }
    ${sharingControls(row, manage, key)}
    <h3>Remove</h3>
    ${confirmDialog({
      id: `remove-${key}-dialog`,
      label: `Remove ${row.alias}`,
      title: `Remove ${row.alias}?`,
      description: "Its key is deleted and agents can't use it.",
      target: { action: `/connections/${encodeURIComponent(row.alias)}/remove`, csrfToken },
      confirmLabel: "Remove",
    })}
    </div>
  </details>`;
}
