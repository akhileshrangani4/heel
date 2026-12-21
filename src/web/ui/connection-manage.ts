import { ceremonyButton } from "./ceremony.ts";
import type { ConnectionRow, ConnectionsProps } from "./connections.ts";
import { sentenceCase } from "./format.ts";
import { flag, type Html, html } from "./html.ts";
import { postForm } from "./layout.ts";
import { btn } from "./shadcn/button.ts";

export type Manage = NonNullable<ConnectionsProps["manage"]>;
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

/** The account's page link for its own forms. */
function unshareTarget(row: ConnectionRow, manage: Manage) {
  return {
    action: `/connections/${encodeURIComponent(row.alias)}/unshare`,
    csrfToken: manage.csrfToken,
  };
}

/**
 * Who may use an account: a list with the owner first and each person or
 * group it's shared with, then a row to share it with someone else.
 */
export function accessCard(row: ConnectionRow, manage: Manage, key: string): Html {
  const people = manage.people ?? [];
  const sharing = row.sharing ?? { sharedWith: [], approvers: [] };
  return html`<section class="set-card">
    <div class="set-body">
      <h2>Who can use it</h2>
      <ul class="set-rows">
        <li class="set-row"><span>You</span><span class="muted">Owner</span></li>
        ${sharing.sharedWith.map(
          (p) => html`<li class="set-row"><span>${principalName(p, true)}</span>
            ${postForm(
              unshareTarget(row, manage),
              { kind: principalKind(p), name: p.user ?? p.group ?? "" },
              html`<button type="submit" class="${btn("outline", "sm")}">Stop sharing</button>`,
            )}</li>`,
        )}
      </ul>
    </div>
    ${
      people.length > 0 &&
      html`<div id="share-${key}" class="set-foot set-foot-form">
        <span class="muted">Share with a person</span>
        <input type="hidden" name="op" value="share" />
        <input type="hidden" name="kind" value="user" />
        <label class="visually-hidden" for="share-${key}-person">Person</label>
        <span class="set-foot-field"><select id="share-${key}-person" name="person">
          ${people.map((name) => html`<option value="${name}">${name}</option>`)}
        </select></span>
        ${ceremonyButton({
          callback: { handler: "manageAccount" },
          intent: "manage-account",
          label: "Share",
          tone: "secondary",
          binding: { alias: row.alias },
          optionsFrom: `share-${key}`,
        })}
      </div>`
    }
    ${
      manage.groups === true &&
      html`<div id="share-${key}-g" class="set-foot set-foot-form">
        <span class="muted">Share with a group</span>
        <input type="hidden" name="op" value="share" />
        <input type="hidden" name="kind" value="group" />
        <label class="visually-hidden" for="share-${key}-group">Group</label>
        <span class="set-foot-field"><input id="share-${key}-group" name="group" maxlength="256" autocomplete="off" placeholder="Group name" /></span>
        ${ceremonyButton({
          callback: { handler: "manageAccount" },
          intent: "manage-account",
          label: "Share",
          tone: "secondary",
          binding: { alias: row.alias },
          optionsFrom: `share-${key}-g`,
        })}
      </div>`
    }
  </section>`;
}

/** Who decides the account's asks: you, or the people an admin names, by scope. */
export function approversCard(row: ConnectionRow, manage: Manage, key: string): Html {
  const sharing = row.sharing ?? { sharedWith: [], approvers: [] };
  const general = sharing.approvers.filter((a) => a.repo === undefined);
  const byRepo = sharing.approvers.filter((a) => a.repo !== undefined);
  const repos = [...new Set(byRepo.flatMap((a) => a.repo ?? []))];

  return html`<section class="set-card">
    <div class="set-body">
      <h2>Who approves</h2>
    </div>
    ${approverForms(row, manage, key, general, byRepo, repos)}
  </section>`;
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
    return html`<div class="set-scope"><p class="muted">An admin sets approvers.</p></div>`;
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
          ${
            isGitHub &&
            html`<details class="set-add">
              <summary>Add approvers for one repo</summary>
              ${approversForm(row, manage, `${key}-new`, "", [])}
            </details>`
          }`;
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
          <div class="set-field">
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
  return html`<div id="approvers-${id}" class="set-scope">
    <div class="set-scope-head">
      <h3>${words.title}</h3>
      <p class="muted">${words.note}</p>
    </div>
    <input type="hidden" name="op" value="approvers" />
    ${repoField(id, repo)}
    <ul class="set-rows">
      ${people.map(
        (name, i) => html`<li class="set-row">
          <label for="approvers-${id}-${String(i)}">${name}</label>
          <input id="approvers-${id}-${String(i)}" class="ui-toggle" type="checkbox" role="switch" name="user:${name}"${flag(
            "checked",
            current.some((a) => a.user === name),
          )} />
        </li>`,
      )}
    </ul>
    ${
      manage.groups === true &&
      html`<div class="set-field">
            <label class="set-label" for="approvers-${id}-groups">Groups</label>
            <textarea id="approvers-${id}-groups" name="groups" rows="1" spellcheck="false" placeholder="One group per line">
${groups.join("\n")}</textarea>
          </div>`
    }
    <div class="set-scope-foot">
      ${ceremonyButton({
        callback: { handler: "manageAccount" },
        intent: "manage-account",
        label: "Save",
        tone: "primary",
        binding: { alias: row.alias },
        optionsFrom: `approvers-${id}`,
      })}
    </div>
  </div>`;
}
