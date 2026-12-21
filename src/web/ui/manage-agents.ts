import { TOKEN_WARNING_DAYS } from "../../gateway/agents.ts";
import type { AgentActivity } from "../../store/activity.ts";
import { ceremonyButton, KEY_ICON } from "./ceremony.ts";
import { confirmDialog, dialog, dialogTrigger } from "./dialog.ts";
import { formatUtc, plural, relativeLabel } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { ELLIPSIS } from "./icons.ts";
import { badge, type FormTarget, notice, postForm, scrollRegion, time } from "./layout.ts";
import { renameAgentDialog } from "./rename-agent.ts";
import { btn } from "./shadcn/button.ts";

/**
 * The Agents page, and managing agents from it: adding one, a new token, a
 * rename, a revoke, workdirs. Adding and giving power ask for a passkey;
 * renaming and taking power away are plain buttons.
 */

const DAYS = [
  { value: "90", label: "90 days" },
  { value: "30", label: "30 days" },
  { value: "365", label: "A year" },
  { value: "never", label: "Never expires" },
];

function daysSelect(id: string): Html {
  return html`<select id="${id}" name="days">
    ${DAYS.map((d) => html`<option value="${d.value}">${d.label}</option>`)}
  </select>`;
}

/** The form that adds an agent: its name, and how long its token lasts. Shown in the Add an agent dialog. */
export function addAgentForm(): Html {
  return html`<form id="add-agent-form" class="stack-form dialog-form" onsubmit="return false">
      <input type="hidden" name="op" value="add" />
      <div class="row">
        <label for="add-agent-name">Name</label>
        <input id="add-agent-name" name="name" maxlength="64" placeholder="claude-code" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
      </div>
      <div class="row">
        <label for="add-agent-days">Token lasts</label>
        ${daysSelect("add-agent-days")}
      </div>
      ${ceremonyButton({
        callback: { handler: "manageAgent" },
        intent: "manage-agent",
        label: "Add",
        icon: KEY_ICON,
        tone: "primary",
        binding: {},
        optionsFrom: "add-agent-form",
        statusId: "add-agent-status",
      })}
      <p id="add-agent-status" class="dialog-status" role="status" aria-live="polite"></p>
    </form>`;
}

interface AgentControlsProps {
  name: string;
  workRoots: readonly string[];
  csrfToken: string;
  /** The viewer's own agent: only then a new token, a rename or a new workdir (admins can only take away). */
  own: boolean;
  /** How many rules name it now, for the rename dialog. */
  naming: number;
}

/** One live agent's controls: a new token, a rename, workdirs, revoke. */
export function agentControls(props: AgentControlsProps): Html {
  // One-to-one, so "a.b" and "a-b" never share an id: a shared id would open
  // the other agent's revoke dialog.
  const key = props.name.replace(/[._]/g, (c) => {
    if (c === ".") return "_d";
    return "__";
  });
  return html`<details class="row-manage">
    <summary class="${btn("ghost", "icon-sm")}" title="Manage ${props.name}"><span class="visually-hidden">Manage ${props.name}</span>${trusted(ELLIPSIS)}</summary>
    <div class="row-manage-panel">
    ${
      props.own &&
      html`<form id="rotate-${key}" onsubmit="return false">
      <label for="rotate-${key}-days">New token lasts</label>
      ${daysSelect(`rotate-${key}-days`)}
      ${ceremonyButton({
        callback: { handler: "manageAgent" },
        intent: "manage-agent",
        label: "New token",
        tone: "secondary",
        binding: { op: "rotate", name: props.name },
        optionsFrom: `rotate-${key}`,
      })}
      <p class="muted">The old one stops working.</p>
    </form>`
    }
    ${props.own && renameAgentDialog({ name: props.name, key, csrfToken: props.csrfToken, naming: props.naming })}
    <h3>heel run folders</h3>
    ${workdirList(props)}
    ${
      props.own &&
      html`<form id="workdir-${key}" onsubmit="return false">
      <label for="workdir-${key}-path">Absolute path on heel's machine</label>
      <input id="workdir-${key}-path" name="path" placeholder="/home/you/project" autocomplete="off" />
      ${ceremonyButton({
        callback: { handler: "manageAgent" },
        intent: "manage-agent",
        label: "Add",
        icon: KEY_ICON,
        tone: "secondary",
        binding: { op: "workdir", name: props.name },
        optionsFrom: `workdir-${key}`,
      })}
    </form>`
    }
    ${confirmDialog({
      id: `revoke-${key}-dialog`,
      label: `Revoke ${props.name}`,
      title: `Revoke ${props.name}?`,
      description: "Its tokens stop working and its name can't be reused.",
      target: {
        action: `/agents/${encodeURIComponent(props.name)}/revoke`,
        csrfToken: props.csrfToken,
      },
      confirmLabel: "Revoke",
    })}
    </div>
  </details>`;
}

function workdirList(props: AgentControlsProps): Html {
  if (props.workRoots.length === 0) return html`<p class="muted">None yet.</p>`;
  return html`<ul class="workdirs">
            ${props.workRoots.map(
              (root) =>
                html`<li><code>${root}</code> ${postForm(
                  {
                    action: `/agents/${encodeURIComponent(props.name)}/workdirs/remove`,
                    csrfToken: props.csrfToken,
                  },
                  { path: root },
                  html`<button type="submit" class="${btn("outline")}">Remove</button>`,
                )}</li>`,
            )}
          </ul>`;
}

/** A new token, shown once; or why it can't be shown. */
export function newTokenPage(
  view: { name: string; token: string; expiresAt: string | null; mcpUrl: string | null } | null,
): Html {
  if (view === null) {
    return html`<h1>New agent token</h1>
      ${notice(
        "info",
        html`<p>Already shown, or over 5 minutes old. Make another from <a href="/agents">Agents</a>.</p>`,
      )}`;
  }
  return html`<h1>${view.name}'s token</h1>
    ${notice(
      "warn",
      html`<p><strong>Copy it now: it's shown once.</strong> Anyone with it can act as ${view.name}.</p>`,
    )}
    <p><label for="new-token">Token</label></p>
    <input id="new-token" class="mono" readonly value="${view.token}" onclick="this.select()" />
    <p class="muted">${tokenExpiry(view.expiresAt)}</p>
    ${
      view.mcpUrl !== null &&
      html`<h2>Add it to the agent</h2>
          <p>MCP address: <code>${view.mcpUrl}</code>, token as a bearer token.</p>
          <p>For Claude Code:</p>
          <input class="mono" readonly value="${claudeCommand(view.mcpUrl, view.token)}" onclick="this.select()" />`
    }
    <p><a class="${btn()}" href="/agents">Done</a></p>`;
}

function tokenExpiry(expiresAt: string | null): Html | string {
  if (expiresAt === null) return "Never expires.";
  return html`Expires ${time(new Date(expiresAt))}.`;
}

/** The command that adds heel to Claude Code with this token. */
function claudeCommand(mcpUrl: string, token: string): string {
  return `claude mcp add --scope user --transport http heel ${mcpUrl} --header "Authorization: Bearer ${token}"`;
}

/** A token's expiry for the Agents page: a date (warned within 14 days), never, or none (also once revoked). */
function tokenCell(revoked: boolean, expiry: Date | "never" | null | undefined, now: Date): Html {
  if (revoked || expiry === null || expiry === undefined) {
    return html`<span class="muted">None</span>`;
  }
  if (expiry === "never") return html`<span class="muted">Never</span>`;
  const days = Math.ceil((expiry.getTime() - now.getTime()) / 86_400_000);
  if (days <= 0) return badge("Expired", "error");
  if (days <= TOKEN_WARNING_DAYS) return html`${time(expiry)} ${badge(`In ${days}d`, "warn")}`;
  return time(expiry);
}

export interface AgentsPageProps {
  agents: readonly AgentActivity[];
  sinceHours: number;
  /** Managing agents here: who may, their workdirs, and what just happened. */
  manage?: {
    csrfToken: string;
    viewerId: string;
    admin: boolean;
    workRoots: ReadonlyMap<string, readonly string[]>;
    /** How many rules name each agent now, for its rename dialog. */
    naming: ReadonlyMap<string, number>;
    done: string | null;
  };
  /** Each agent's static token expiry: a date, "never", or null without one. */
  tokens?: ReadonlyMap<string, Date | "never" | null>;
  now?: Date;
  /** Background scripts running or parked, each with the form that stops it. */
  scripts?: readonly {
    id: string;
    agentName: string;
    status: string;
    approvalId: string | null;
    calls: number;
    startedAt: Date;
    stop: FormTarget;
  }[];
  /** True right after the viewer stopped one. */
  stopped?: boolean;
}

export function agentsPage(props: AgentsPageProps): Html {
  const now = props.now ?? new Date();
  const expiring = props.agents.filter((a) => {
    const t = props.tokens?.get(a.agentId);
    return (
      !a.revoked &&
      t instanceof Date &&
      t.getTime() - now.getTime() <= TOKEN_WARNING_DAYS * 86_400_000
    );
  });
  const running = runningScripts(props.scripts ?? [], now);
  return html`<div class="page-head">
      <div>
        <h1>Agents</h1>
      </div>
      ${props.manage !== undefined && dialogTrigger({ dialogId: "add-agent-dialog", label: html`<span aria-hidden="true">+</span> Add agent`, className: btn("default", "sm") })}
    </div>
    ${
      props.manage !== undefined &&
      dialog({
        id: "add-agent-dialog",
        title: "Add an agent",
        body: addAgentForm(),
      })
    }
    ${props.stopped === true && notice("info", html`<p>Stopped.</p>`)}
    ${doneNotice(props.manage?.done)}
    ${
      expiring.length !== 0 &&
      notice(
        "warn",
        html`<p>
              ${tokensExpire(expiring.length)}
              soon: ${expiring.map((a) => a.name).join(", ")}.
            </p>`,
      )
    }
    ${running}
    ${agentList(props, now)}`;
}

function doneNotice(done: string | null | undefined): Html | "" {
  if (done === null || done === undefined) return "";
  return notice("ok", html`<p>${done}</p>`);
}

function tokensExpire(n: number): string {
  if (n === 1) return "One agent's token expires";
  return `${String(n)} agents' tokens expire`;
}

type RunningScript = NonNullable<AgentsPageProps["scripts"]>[number];

/** Background scripts running or parked, each with the form that stops it. */
function runningScripts(scripts: readonly RunningScript[], now: Date): Html | "" {
  if (scripts.length === 0) return "";
  return html`<section aria-labelledby="scripts-heading" class="agents-section">
          <h2 id="scripts-heading">Running scripts</h2>
          ${scrollRegion(
            "Running scripts",
            html`<table class="data rows-table">
              <caption class="visually-hidden">Running scripts</caption>
              <thead>
                <tr><th scope="col">Agent</th><th scope="col">Status</th><th scope="col">Started</th><th scope="col">Calls</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr>
              </thead>
              <tbody>
                ${scripts.map(
                  (s) => html`<tr>
                    <td><strong>${s.agentName}</strong>
                      <span class="cell-sub"><a href="/activity?script=${encodeURIComponent(s.id)}">Calls</a>${s.approvalId !== null && html` · <a href="/approvals/${encodeURIComponent(s.approvalId)}">Its approval</a>`}</span></td>
                    <td>${scriptBadge(s.status)}</td>
                    <td class="muted">${relative(s.startedAt, now)}</td>
                    <td>${String(s.calls)}</td>
                    <td class="cell-actions">${postForm(s.stop, {}, html`<button type="submit" class="${btn("outline", "sm")}">Stop</button>`)}</td>
                  </tr>`,
                )}
              </tbody>
            </table>`,
          )}
        </section>`;
}

function scriptBadge(status: string): Html {
  if (status === "parked") return badge("Waiting for approval", "warn");
  return badge("Running", "info");
}

function agentList(props: AgentsPageProps, now: Date): Html {
  if (props.agents.length === 0) {
    return html`<div class="req-empty">
            <span class="req-empty-icon agents-empty-icon">${trusted(BOT_ICON)}</span>
            <p class="req-empty-title">No agents yet</p>
            ${props.manage === undefined && html`<p class="muted">From the command line: <code>heel agent add &lt;name&gt;</code></p>`}
          </div>`;
  }
  return scrollRegion(
    "Agents",
    html`<table class="data rows-table agents-table">
              <caption class="visually-hidden">Agents</caption>
              <thead>
                <tr>
                  <th scope="col">Agent</th>
                  <th scope="col">Last call</th>
                  <th scope="col">Last ${String(props.sinceHours)}h</th>
                  <th scope="col">Token</th>
                  <th scope="col">Status</th>
                  <th scope="col"><span class="visually-hidden">Manage</span></th>
                </tr>
              </thead>
              <tbody>
                ${props.agents.map((a) => agentRow(a, props.tokens?.get(a.agentId), now, props.manage))}
              </tbody>
            </table>`,
  );
}

/** lucide's bot. */
const BOT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>`;

/** A relative time, with the full UTC instant in the tooltip and the datetime. */
function relative(at: Date, now: Date): Html {
  return html`<time datetime="${at.toISOString()}" title="${formatUtc(at)}">${relativeLabel(at, now)}</time>`;
}

function lastCall(at: Date | null, now: Date): Html | string {
  if (at === null) return "Never";
  return relative(at, now);
}

function agentState(revoked: boolean): Html {
  if (revoked) return badge("Revoked", "muted");
  return badge("Active", "ok");
}

/** What an agent did in the window, as one line of words. */
function windowLine(a: AgentActivity): string {
  const parts = [plural(a.calls, "call")];
  if (a.denied > 0) parts.push(`${String(a.denied)} denied`);
  if (a.asked > 0) parts.push(`${String(a.asked)} asked`);
  if (a.wouldHaveStopped > 0) parts.push(`would stop ${String(a.wouldHaveStopped)}`);
  return parts.join(" · ");
}

/** One agent: who owns it, its last call, what it did in the window, its token, and its controls. */
function agentRow(
  a: AgentActivity,
  token: Date | "never" | null | undefined,
  now: Date,
  manage?: {
    csrfToken: string;
    viewerId: string;
    admin: boolean;
    workRoots: ReadonlyMap<string, readonly string[]>;
    naming: ReadonlyMap<string, number>;
  },
): Html {
  const controls =
    manage !== undefined &&
    !a.revoked &&
    (manage.admin || a.ownerId === manage.viewerId) &&
    agentControls({
      name: a.name,
      workRoots: manage.workRoots.get(a.agentId) ?? [],
      csrfToken: manage.csrfToken,
      own: a.ownerId === manage.viewerId,
      naming: manage.naming.get(a.agentId) ?? 0,
    });
  return html`<tr data-agent="${a.name}"${a.revoked && html` data-revoked`}>
    <td>
      <a class="agent-name" href="/activity?agent=${a.agentId}">${a.name}</a>
      <span class="cell-sub">${a.owner}${a.accounts.length !== 0 && html` · <span class="mono">${a.accounts.join(", ")}</span>`}</span>
    </td>
    <td class="muted">${lastCall(a.lastCallAt, now)}</td>
    <td class="muted">${windowLine(a)}</td>
    <td>${tokenCell(a.revoked, token, now)}</td>
    <td>${agentState(a.revoked)}</td>
    <td class="cell-actions">${controls}</td>
  </tr>`;
}
