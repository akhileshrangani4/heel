import { AUDIT_KINDS, type AuditKind } from "../../core/audit.ts";
import type { Suggestion } from "../../core/suggestions.ts";
import type { ActivityRow } from "../../store/activity.ts";
import { COLUMNS, dayKey, KIND_LABEL, rowsByDay } from "./activity-rows.ts";
import { hiddenCountLine } from "./hidden-count.ts";
import { flag, type Html, html, trusted } from "./html.ts";
import { X_ICON } from "./icons.ts";
import { scrollRegion } from "./layout.ts";
import { btn } from "./shadcn/button.ts";

/**
 * The observability pages: what agents did, as heel decided it. Every
 * row here is an audit row; nothing is shown that the audit log doesn't
 * hold, and a person sees only their own agents' rows unless they're an
 * admin.
 */

/** lucide's download. */
const DOWNLOAD_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg>`;

type ActivityFilter = {
  agent?: string | undefined;
  account?: string | undefined;
  kind?: string | undefined;
  script?: string | undefined;
};

/** lucide's list-filter. */
const FILTER_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M7 12h10"/><path d="M10 18h4"/></svg>`;
/** lucide's check, shown on the chosen option. */
const OPTION_CHECK = `<svg class="act-option-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

function activityUrl(query: string): string {
  if (query === "") return "/activity";
  return `/activity?${query}`;
}

/** `/activity` with the filter's params, minus `drop`. */
function activityHref(filter: ActivityFilter, drop?: keyof ActivityFilter): string {
  const query = new URLSearchParams(
    Object.entries(filter).filter(
      (e): e is [string, string] => e[1] !== undefined && e[0] !== drop,
    ),
  ).toString();
  return activityUrl(query);
}

/** The filter's params, and any extra ones, as a query string. */
function filterQuery(filter: ActivityFilter, extra: Record<string, string>): string {
  return new URLSearchParams(
    Object.entries({ ...filter, ...extra }).filter(
      (e): e is [string, string] => e[1] !== undefined,
    ),
  ).toString();
}

function option(name: string, value: string, label: string, checked: boolean): Html {
  return html`<label class="act-option"><input type="radio" name="${name}" value="${value}"${flag("checked", checked)} /><span>${label}</span>${trusted(OPTION_CHECK)}</label>`;
}

/** The accounts to choose from, with the filtered one first when the log doesn't list it. */
function accountChoices(
  chosen: string | undefined,
  accounts: readonly string[],
): readonly string[] {
  if (chosen === undefined || accounts.includes(chosen)) return accounts;
  return [chosen, ...accounts];
}

/** A text box when no accounts are known; otherwise one choice per account. */
function accountOptions(filter: ActivityFilter, choices: readonly string[]): Html {
  if (choices.length === 0) {
    return html`<label class="visually-hidden" for="f-account">Account</label><input id="f-account" name="account" placeholder="Any account" value="${filter.account ?? ""}" />`;
  }
  return html`${option("account", "", "Any account", filter.account === undefined)}${choices.map((name) => option("account", name, name, name === filter.account))}`;
}

/** Clearing the filters keeps a script's calls in view. */
function clearHref(script: string | undefined): string {
  if (script === undefined) return "/activity";
  return `/activity?script=${encodeURIComponent(script)}`;
}

/**
 * One Filter button that opens a panel with agent, account and decision as
 * lists of choices; Apply submits it as a plain GET form, so it works with no
 * script. The live stream reads the same params from the table.
 */
function filterMenu(
  filter: ActivityFilter,
  agents: readonly { id: string; name: string }[],
  accounts: readonly string[],
): Html {
  return html`<details class="act-filter">
    <summary class="${btn("outline", "sm")}">${trusted(FILTER_ICON)}Filter</summary>
    <form method="get" action="/activity" class="act-filter-panel">
      ${filter.script !== undefined && html`<input type="hidden" name="script" value="${filter.script}" />`}
      <div class="act-filter-groups">
        <fieldset class="act-filter-group">
          <legend>Agent</legend>
          ${option("agent", "", "Any agent", filter.agent === undefined)}
          ${agents.map((a) => option("agent", a.id, a.name, a.id === filter.agent))}
        </fieldset>
        <fieldset class="act-filter-group">
          <legend>Account</legend>
          ${accountOptions(filter, accountChoices(filter.account, accounts))}
        </fieldset>
        <fieldset class="act-filter-group">
          <legend>Decision</legend>
          ${option("kind", "", "Any decision", filter.kind === undefined)}
          ${AUDIT_KINDS.map((kind) => option("kind", kind, KIND_LABEL[kind], kind === filter.kind))}
        </fieldset>
      </div>
      <div class="act-filter-actions">
        <a class="${btn("ghost", "sm")}" href="${clearHref(filter.script)}">Clear</a>
        <button type="submit" class="${btn("default", "sm")}">Apply</button>
      </div>
    </form>
  </details>`;
}

/** The filters in force, each with an x that drops it. */
function filterChips(filter: ActivityFilter, names: ReadonlyMap<string, string>): Html | "" {
  const chips: Html[] = [];
  const chip = (label: string, value: string, key: keyof ActivityFilter) =>
    chips.push(
      html`<span class="act-chip-filter">${label}: <strong>${value}</strong><a href="${activityHref(filter, key)}" aria-label="Remove the ${label.toLowerCase()} filter">${trusted(X_ICON)}</a></span>`,
    );
  if (filter.agent !== undefined) chip("Agent", names.get(filter.agent) ?? filter.agent, "agent");
  if (filter.account !== undefined) chip("Account", filter.account, "account");
  if (filter.kind !== undefined)
    chip("Decision", KIND_LABEL[filter.kind as AuditKind] ?? filter.kind, "kind");
  if (chips.length === 0) return "";
  return html`${chips}`;
}

export interface ActivityPageProps {
  rows: readonly ActivityRow[];
  agents: readonly { id: string; name: string }[];
  /** Account names seen in the audit log, for the filter; a text box without them. */
  accounts?: readonly string[];
  now?: Date;
  filter: {
    agent?: string | undefined;
    account?: string | undefined;
    kind?: string | undefined;
    /** One code-mode script's calls. */
    script?: string | undefined;
  };
  nextBefore: number | null;
  /** True on an older page (the URL carried `before`), so "Newer" goes back to the latest. */
  paged?: boolean;
  /** Messages heel hid from agents in the viewer's own accounts, last 30 days. */
  hidden: number;
  suggestions: readonly Suggestion[];
  /** Rules suggested from what the viewer decided, as cards. */
  learned?: Html | "";
  /** An admin: they may download the whole audit log. */
  canExport?: boolean;
}

export function activityPage(props: ActivityPageProps): Html {
  const now = props.now ?? new Date();
  const latest = props.rows[0]?.id ?? 0;
  const names = new Map(props.agents.map((a) => [a.id, a.name]));
  const filtered =
    props.filter.agent !== undefined ||
    props.filter.account !== undefined ||
    props.filter.kind !== undefined;
  const accounts = props.accounts ?? [];
  return html`<h1>Activity</h1>
    ${
      props.filter.script !== undefined &&
      html`<p>One script's calls. <a href="/activity">All activity</a></p>`
    }
    ${hiddenCountLine(props.hidden)}
    <div class="act-toolbar">
      <div class="act-filter-bar">${filterMenu(props.filter, props.agents, accounts)} ${filterChips(props.filter, names)}</div>
      ${
        props.canExport === true &&
        html`<details class="audit-export">
          <summary class="${btn("outline", "icon-sm")}" title="Download the audit log"><span class="visually-hidden">Download the audit log</span>${trusted(DOWNLOAD_ICON)}</summary>
          <div class="audit-export-panel">
            <p class="audit-export-title">Download the audit log</p>
            <p class="muted">Leave the days empty for all of it.</p>
            <form method="get" action="/activity/export" class="stack-form">
              <div class="row">
                <label for="export-since">From (day)</label>
                <input id="export-since" name="since" type="date" />
              </div>
              <div class="row">
                <label for="export-until">To (day, included)</label>
                <input id="export-until" name="until" type="date" />
              </div>
              <button type="submit" class="${btn("outline")}">Download (.jsonl)</button>
            </form>
          </div>
        </details>`
      }
    </div>
    ${
      props.paged !== true &&
      html`<p class="act-live-note" id="activity-live-note" role="status" hidden>Signed out. <a href="/sign-in?next=${encodeURIComponent(activityHref(props.filter))}">Sign in</a> to see new activity.</p>`
    }
    ${
      props.rows.length === 0 &&
      html`<div class="card req-empty">
            <p><strong>${emptyWords(filtered)}</strong></p>
          </div>`
    }
    ${scrollRegion(
      "Decisions",
      html`<table class="data act-table" id="activity" data-latest="${String(latest)}" data-today="${dayKey(now)}" data-filter="${filterQuery(props.filter, {})}"${props.paged !== true && html` data-live`}${props.rows.length === 0 && html` hidden`}>
        <caption class="visually-hidden">Decisions</caption>
        <thead class="visually-hidden">
          <tr>
            <th scope="col">Decision</th>
            <th scope="col">What happened</th>
            <th scope="col">When</th>
          </tr>
        </thead>
        <tbody>
          ${rowsByDay(props.rows, names, now)}
        </tbody>
      </table>`,
    )}
    ${pagesNav(props)}
    ${props.learned ?? ""}
    <h2>Suggested from Watch mode</h2>
    ${suggestionsView(props.suggestions)}`;
}

function emptyWords(filtered: boolean): string {
  if (filtered) return "Nothing matches these filters.";
  return "No decisions yet.";
}

/** Newer and Older, once there is more than one page. */
function pagesNav(props: ActivityPageProps): Html | "" {
  const paged = props.paged === true;
  if (props.rows.length === 0 || (props.nextBefore === null && !paged)) return "";
  return html`<nav class="act-pages" aria-label="Pages">
            <span class="muted">Showing ${String(props.rows.length)} ${paged && "older "}${decisionWord(props.rows.length)}</span>
            <span class="act-pages-buttons">
              ${newerLink(paged, filterQuery(props.filter, {}))}
              ${olderLink(props.filter, props.nextBefore)}
            </span>
          </nav>`;
}

function decisionWord(n: number): string {
  if (n === 1) return "decision";
  return "decisions";
}

/** An older page links back to the latest; the latest has nothing newer. */
function newerLink(paged: boolean, query: string): Html {
  if (!paged) return html`<span class="${btn("outline", "sm")}" aria-disabled="true">Newer</span>`;
  return html`<a class="${btn("outline", "sm")}" href="${activityUrl(query)}">Newer</a>`;
}

function olderLink(filter: ActivityFilter, nextBefore: number | null): Html {
  if (nextBefore === null) {
    return html`<span class="${btn("outline", "sm")}" aria-disabled="true">Older</span>`;
  }
  return html`<a class="${btn("outline", "sm")}" href="/activity?${filterQuery(filter, { before: String(nextBefore) })}">Older</a>`;
}

function suggestionsView(suggestions: readonly Suggestion[]): Html {
  if (suggestions.length === 0) return html`<p class="muted">Nothing yet.</p>`;
  return html`<pre class="mono">${suggestions.map((s) => s.yaml).join("\n")}</pre>`;
}

/**
 * The Filter and Download panels: Escape or a click outside closes them (on
 * a phone the filter sheet covers its own button), and opening one closes
 * the other.
 */
export const ACTIVITY_PANELS_SCRIPT = `
(() => {
  const panels = [...document.querySelectorAll("details.act-filter, details.audit-export")];
  for (const panel of panels) {
    panel.addEventListener("toggle", () => {
      if (panel.open) for (const other of panels) if (other !== panel) other.open = false;
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const panel of panels) {
      if (!panel.open) continue;
      panel.open = false;
      panel.querySelector("summary").focus();
    }
  });
  document.addEventListener("click", (event) => {
    for (const panel of panels) if (panel.open && !panel.contains(event.target)) panel.open = false;
  });
})();
`;

/**
 * The live stream: puts each row the server sends under its day's heading,
 * adding "Today" (or the day, in words as the server writes it) when the
 * newest heading is another day.
 */
export const ACTIVITY_SCRIPT = `${ACTIVITY_PANELS_SCRIPT}
(() => {
  const table = document.getElementById("activity");
  // An older page doesn't take live rows: they belong on the newest page.
  if (!table || !table.hasAttribute("data-live") || !window.EventSource) return;
  const filter = table.dataset.filter;
  let latest = table.dataset.latest;
  let source = null;
  const dayName = (day) =>
    day === table.dataset.today
      ? "Today"
      : new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const onRow = (event) => {
    if (event.lastEventId) latest = event.lastEventId;
    const body = table.querySelector("tbody");
    const holder = document.createElement("tbody");
    holder.innerHTML = event.data;
    const row = holder.firstElementChild;
    if (!row) return;
    const day = row.dataset.day;
    let head = body.querySelector("tr.day");
    if (!head || head.dataset.day !== day) {
      head = document.createElement("tr");
      head.className = "day";
      head.dataset.day = day;
      const cell = document.createElement("th");
      cell.colSpan = ${String(COLUMNS)};
      cell.scope = "colgroup";
      cell.textContent = dayName(day) + " ";
      const count = document.createElement("span");
      count.className = "day-count";
      count.textContent = "0";
      cell.appendChild(count);
      head.appendChild(cell);
      body.insertBefore(head, body.firstChild);
    }
    const count = head.querySelector(".day-count");
    if (count) count.textContent = String(Number(count.textContent || "0") + 1);
    head.after(row);
    table.hidden = false;
    const empty = table.closest(".table-scroll")?.previousElementSibling;
    if (empty && empty.classList.contains("req-empty")) empty.remove();
  };
  // A dropped connection or the server's own 10-minute end leaves the source
  // CONNECTING, and it resumes by itself. CLOSED means heel answered with
  // something other than a stream: if a session check now gets 401, the
  // session ended, so say so and offer sign-in. Rows on screen stay.
  const onError = async (event) => {
    if (event.target.readyState !== EventSource.CLOSED || event.target !== source) return;
    try {
      const check = await fetch("/activity", { method: "HEAD", redirect: "manual" });
      if (check.status !== 401) return;
    } catch { return; }
    const note = document.getElementById("activity-live-note");
    if (note) note.hidden = false;
  };
  const open = () => {
    if (source) return;
    source = new EventSource("/activity/stream?after=" + latest + (filter ? "&" + filter : ""));
    source.addEventListener("row", onRow);
    source.addEventListener("error", onError);
  };
  const close = () => {
    if (source) source.close();
    source = null;
  };
  // Chrome allows 6 connections to heel. Only a page you're looking at holds
  // a stream: a hidden tab or a page you left closes it, and it picks up
  // after the last row it showed when you're back.
  document.addEventListener("visibilitychange", () => (document.hidden ? close() : open()));
  window.addEventListener("pagehide", close);
  window.addEventListener("pageshow", (event) => { if (event.persisted && !document.hidden) open(); });
  if (!document.hidden) open();
})();
`;
