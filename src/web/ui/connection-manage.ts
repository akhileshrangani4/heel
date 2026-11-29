import { ceremonyButton } from "./ceremony.ts";
import type { ConnectionRow, ConnectionsProps } from "./connections.ts";
import { type Html, html, trusted } from "./html.ts";
import { ELLIPSIS } from "./icons.ts";
import { postForm } from "./layout.ts";
import { btn } from "./shadcn/button.ts";

type Manage = NonNullable<ConnectionsProps["manage"]>;

function principalName(p: { user?: string; group?: string }): string {
  return p.user ?? `the ${p.group ?? "?"} group`;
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
  const isGitHub = row.provider === "github" || row.provider === "cli:gh";
  const repos = [...new Set(byRepo.flatMap((a) => (a.repo === undefined ? [] : [a.repo])))];
  return html`<h3>Who can use it</h3>
    <ul class="plain-list">
      <li>You (it's yours)</li>
      ${sharing.sharedWith.map(
        (p) => html`<li>${principalName(p)}
          ${postForm(
            {
              action: `/connections/${encodeURIComponent(row.alias)}/unshare`,
              csrfToken: manage.csrfToken,
            },
            { kind: p.group === undefined ? "user" : "group", name: p.user ?? p.group ?? "" },
            html`<button type="submit" class="${btn("outline", "sm")}">Stop sharing</button>`,
          )}
        </li>`,
      )}
    </ul>
    <div id="share-${key}" class="stack-form">
      <input type="hidden" name="op" value="share" />
      ${
        manage.groups === true
          ? html`<div class="row">
              <label for="share-${key}-kind">Share with</label>
              <select id="share-${key}-kind" name="kind">
                <option value="user">a person</option>
                <option value="group">a group</option>
              </select>
            </div>
            <div class="row">
              <label for="share-${key}-group">Group (if a group)</label>
              <input id="share-${key}-group" name="group" maxlength="256" autocomplete="off" />
            </div>`
          : html`<input type="hidden" name="kind" value="user" />`
      }
      <div class="row">
        <label for="share-${key}-person">Person</label>
        <select id="share-${key}-person" name="person">
          ${people.map((name) => html`<option value="${name}">${name}</option>`)}
        </select>
      </div>
      ${ceremonyButton({
        callback: { handler: "manageAccount" },
        intent: "manage-account",
        label: "Share with your passkey",
        tone: "secondary",
        binding: { alias: row.alias },
        optionsFrom: `share-${key}`,
      })}
    </div>
    <h3>Who approves its requests</h3>
    <p class="muted">${
      general.length === 0 ? "You do." : `${general.map(principalName).join(", ")}, instead of you.`
    }${repos
      .map(
        (repo) =>
          ` For ${repo}: ${byRepo
            .filter((a) => a.repo === repo)
            .map(principalName)
            .join(", ")}.`,
      )
      .join("")}</p>
    ${
      manage.admin === true
        ? html`${approversForm(row, manage, `${key}-all`, null, general)}
          ${repos.map((repo, i) =>
            approversForm(
              row,
              manage,
              `${key}-r${String(i)}`,
              repo,
              byRepo.filter((a) => a.repo === repo),
            ),
          )}
          ${isGitHub ? approversForm(row, manage, `${key}-new`, "", []) : ""}`
        : html`<p class="muted">An admin sets who approves an account's requests.</p>`
    }`;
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
  const groups = current.flatMap((a) => (a.group === undefined ? [] : [a.group]));
  const title =
    repo === null ? "For every call" : repo === "" ? "For one repo" : `For ${repo} only`;
  return html`<div id="approvers-${id}" class="stack-form approvers-form">
    <p class="muted"><strong>${title}</strong></p>
    <input type="hidden" name="op" value="approvers" />
    ${
      repo === ""
        ? html`<input type="hidden" name="scope" value="repo" />
          <div class="row">
            <label for="approvers-${id}-repo">Repo</label>
            <input id="approvers-${id}-repo" name="repo" placeholder="owner/name" autocomplete="off" />
          </div>`
        : html`<input type="hidden" name="repo" value="${repo ?? ""}" />`
    }
    ${people.map(
      (name, i) => html`<div class="row">
        <label for="approvers-${id}-${String(i)}">${name}</label>
        <input id="approvers-${id}-${String(i)}" type="checkbox" name="user:${name}"${current.some((a) => a.user === name) ? " checked" : ""} />
      </div>`,
    )}
    ${
      manage.groups === true
        ? html`<div class="row">
            <label for="approvers-${id}-groups">Groups (one per line)</label>
            <textarea id="approvers-${id}-groups" name="groups" rows="2" spellcheck="false">
${groups.join("\n")}</textarea>
          </div>`
        : ""
    }
    <p class="muted">${
      repo === null
        ? "Nobody named means the owner decides again."
        : repo === ""
          ? "Calls on that repo go to them instead, replacing any approvers it already has."
          : "Nobody named means calls on this repo go back to the approvers for every call."
    }</p>
    ${ceremonyButton({
      callback: { handler: "manageAccount" },
      intent: "manage-account",
      label: "Save with your passkey",
      tone: "secondary",
      binding: { alias: row.alias },
      optionsFrom: `approvers-${id}`,
    })}
  </div>`;
}

export function rowControls(row: ConnectionRow, manage: Manage, index: number): Html {
  const { csrfToken } = manage;
  // By row, not by name: no two names can make the same id.
  const key = `row${String(index)}`;
  return html`<details class="conn-manage">
    <summary class="${btn("ghost", "icon-sm")}" title="Manage ${row.alias}"><span class="visually-hidden">Manage ${row.alias}</span>${trusted(ELLIPSIS)}</summary>
    <div class="conn-manage-panel">
    <p class="conn-manage-title">Manage <span class="mono">${row.alias}</span></p>
    ${
      row.holdsKey === true
        ? html`<div id="rekey-${key}" class="stack-form">
            <div class="row">
              <label for="rekey-${key}-key">New key</label>
              <input id="rekey-${key}-key" name="key" type="password" autocomplete="off" />
            </div>
            ${ceremonyButton({
              callback: { handler: "manageAccount" },
              intent: "manage-account",
              label: "Replace with your passkey",
              tone: "secondary",
              binding: { op: "rekey", alias: row.alias },
              optionsFrom: `rekey-${key}`,
            })}
          </div>`
        : ""
    }
    ${sharingControls(row, manage, key)}
    <h3>Remove it</h3>
    ${postForm(
      { action: `/connections/${encodeURIComponent(row.alias)}/remove`, csrfToken },
      {},
      html`<button type="submit" class="${btn("danger")}" onclick="return confirm('Remove ${row.alias}? Its stored key goes, and agents can no longer use it.')">Remove ${row.alias}</button>`,
    )}
    </div>
  </details>`;
}
