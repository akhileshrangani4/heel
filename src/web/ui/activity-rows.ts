import type { AuditKind } from "../../core/audit.ts";
import { DENY_REASONS } from "../../core/rules/evaluate.ts";
import { HARD_DENY_REASONS } from "../../gateway/pipeline/ports.ts";
import type { ActivityRow } from "../../store/activity.ts";
import { formatUtc } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_DOWN } from "./icons.ts";
import { badge, time } from "./layout.ts";
import { actionPhrase } from "./summary.ts";

/**
 * One audit row as the Activity page shows it: the decision as a pill, a
 * sentence built only from the row, and its details folded away, with a
 * heading before each new day.
 */

const KIND_TONE: Record<string, "ok" | "warn" | "error" | "muted"> = {
  allow: "ok",
  executed: "ok",
  approved: "ok",
  deny: "error",
  approval_denied: "error",
  ask: "warn",
  paused: "warn",
  expired: "muted",
  would_allow: "muted",
  would_deny: "warn",
  would_ask: "warn",
};

/** Each decision in words, for its pill and the Decision filter. */
export const KIND_LABEL: Record<AuditKind, string> = {
  allow: "allowed",
  deny: "denied",
  ask: "asked",
  paused: "paused",
  expired: "expired",
  approved: "approved",
  approval_denied: "you denied",
  executed: "ran",
  would_allow: "would allow",
  would_deny: "would deny",
  would_ask: "would ask",
};

/**
 * What happened, as a sentence built only from the audit row: who, the
 * action in heel's own words, and the account. Never the agent's text.
 */
export function activitySentence(row: ActivityRow, agent: string): string {
  const what = actionPhrase(row.action, row.tool);
  const on = `on ${row.account}`;
  switch (row.kind) {
    case "allow":
      return `${agent} was allowed to ${what} ${on}`;
    case "deny":
      return `${agent} was stopped from trying to ${what} ${on}`;
    case "ask":
      return `${agent} asked to ${what} ${on}`;
    case "paused":
      return `${agent} tried to ${what} ${on} while paused`;
    case "expired":
      return `${agent}'s request to ${what} ${on} expired`;
    case "approved":
      return `${agent}'s request to ${what} ${on} was approved`;
    case "approval_denied":
      return `${agent}'s request to ${what} ${on} was denied`;
    case "executed":
      return `${agent}'s approved request to ${what} ${on} ran`;
    case "would_allow":
      return `${agent} would have been allowed to ${what} ${on}`;
    case "would_deny":
      return `${agent} would have been stopped from trying to ${what} ${on}`;
    case "would_ask":
      return `${agent} would have had to ask to ${what} ${on}`;
  }
}

/** The UTC day a row falls on, as `YYYY-MM-DD`; headings and the live stream group by it. */
export function dayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function dayLabel(day: string, now: Date): string {
  const today = dayKey(now);
  if (day === today) return "Today";
  if (day === dayKey(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  const date = new Date(`${day}T00:00:00Z`);
  const thisYear = date.getUTCFullYear() === now.getUTCFullYear();
  return date.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(!thisYear && { year: "numeric" as const }),
    timeZone: "UTC",
  });
}

/** The table's columns; the live script spans a day heading across them. */
export const COLUMNS = 3;

function dayRow(day: string, now: Date, count: number): Html {
  return html`<tr class="day" data-day="${day}"><th colspan="${String(COLUMNS)}" scope="colgroup">${dayLabel(day, now)} <span class="day-count">${String(count)}</span></th></tr>`;
}

/** The time of day, `HH:MM` UTC; the full instant is in the tooltip, the datetime and Details. */
function timeOfDay(at: Date): Html {
  return html`<time datetime="${at.toISOString()}" title="${formatUtc(at)}">${at.toISOString().slice(11, 16)}</time>`;
}

function ruleText(row: ActivityRow): string | null {
  if (row.rule === null) return null;
  return row.rule.name ?? `${row.rule.file}:${row.rule.line}`;
}

/** Reasons heel denies with while reading the call, before any rule runs. */
const BEFORE_RULES: ReadonlySet<string> = new Set<string>(
  HARD_DENY_REASONS.filter((reason) => !(DENY_REASONS as readonly string[]).includes(reason)),
);

function ruleLine(rule: string | null, reason: string | null): Html {
  if (rule === null && reason !== null && BEFORE_RULES.has(reason)) {
    return html`<span class="muted">denied before any rule ran</span>`;
  }
  if (rule === null) return html`<span class="muted">no rule matched</span>`;
  return html`<span class="muted">rule <span class="mono">${rule}</span></span>`;
}

function ruleDetail(rule: ActivityRow["rule"]): Html {
  if (rule === null) return html`<span class="muted">none</span>`;
  return html`<span class="mono">${rule.name ?? ""} ${rule.file}:${String(rule.line)}</span>`;
}

export function activityRow(row: ActivityRow, agentName?: string): Html {
  const watch = row.mode !== null && row.mode !== "enforce";
  const rule = ruleText(row);
  return html`<tr data-id="${String(row.id)}" data-day="${dayKey(row.at)}">
    <td class="act-kind">${badge(KIND_LABEL[row.kind] ?? row.kind.replaceAll("_", " "), KIND_TONE[row.kind] ?? "muted")}${
      watch && html`<span class="muted act-watch">watch</span>`
    }</td>
    <td class="act-what">
      <p class="act-sentence">${activitySentence(row, agentName ?? "An agent")}</p>
      <p class="act-meta">
        <code class="act-chip">${row.action ?? row.tool}</code>
        ${ruleLine(rule, row.reason)}
        ${row.reason !== null && html`<span class="muted act-reason">${row.reason.replaceAll("_", " ")}</span>`}
      </p>
      <details class="act-details">
        <summary>Details${trusted(CHEVRON_DOWN)}</summary>
        <dl class="facts">
          <dt>Account</dt><dd class="mono">${row.account} <span class="muted">(${row.provider})</span></dd>
          <dt>When</dt><dd>${time(row.at)}</dd>
          <dt>Tool</dt><dd class="mono">${row.tool}</dd>
          <dt>Rule</dt><dd>${ruleDetail(row.rule)}</dd>
          ${row.reason !== null && html`<dt>Reason</dt><dd>${row.reason}</dd>`}
          ${watch && html`<dt>Mode</dt><dd>${row.mode ?? ""} (the call ran; this is what your rules would have done)</dd>`}
          ${row.approvalId !== null && html`<dt>Approval</dt><dd><a class="mono" href="/approvals/${encodeURIComponent(row.approvalId)}">${row.approvalId}</a></dd>`}
          ${row.scriptId !== null && html`<dt>Script</dt><dd><a href="/activity?script=${encodeURIComponent(row.scriptId)}">This script's calls</a></dd>`}
        </dl>
      </details>
    </td>
    <td class="act-when">${timeOfDay(row.at)}</td>
  </tr>`;
}

/** Rows with a heading before each new day, newest first. */
export function rowsByDay(
  rows: readonly ActivityRow[],
  names: ReadonlyMap<string, string>,
  now: Date,
): Html[] {
  const out: Html[] = [];
  const perDay = new Map<string, number>();
  for (const row of rows) perDay.set(dayKey(row.at), (perDay.get(dayKey(row.at)) ?? 0) + 1);
  let current: string | null = null;
  for (const row of rows) {
    const day = dayKey(row.at);
    if (day !== current) {
      out.push(dayRow(day, now, perDay.get(day) ?? 0));
      current = day;
    }
    out.push(activityRow(row, names.get(row.agentId)));
  }
  return out;
}
