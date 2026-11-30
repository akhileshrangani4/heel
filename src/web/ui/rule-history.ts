import type { RuleChangeView } from "../../store/rule-changes.ts";
import { diffLines } from "./diff-lines.ts";
import { formatRelative, formatUtc } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_DOWN } from "./icons.ts";
import { badge, type Tone } from "./layout.ts";

/** Only the lines a change added or removed: unchanged lines would bury them. */
function changedOnly(diff: string): string {
  return diff
    .split("\n")
    .filter((line) => line.startsWith("+ ") || line.startsWith("- "))
    .join("\n");
}

/** Who made the change; null when the badge already says all there is ("Outside heel"). */
function who(change: RuleChangeView): Html | null {
  if (change.source === "web") {
    return html`Changed by ${change.decidedBy ?? "someone no longer here"}.`;
  }
  if (change.source === "outside") return null;
  const by = change.decidedBy ?? "someone no longer here";
  const proposal = proposalLink(change.proposalId);
  if (change.origin === "heel") {
    return html`Added by ${by} from heel's suggestion for ${change.agent ?? "an agent"}${proposal}.`;
  }
  return html`Added by ${by} from what ${change.agent ?? "an agent"} proposed${proposal}${withRequest(change.requestId)}.`;
}

/** A proposal approved together with a connection, under one passkey. */
function withRequest(requestId: string | null): Html | "" {
  if (requestId === null) return "";
  return html`, with <a href="/requests/${encodeURIComponent(requestId)}">the connection it names</a>`;
}

function proposalLink(proposalId: string | null): Html | "" {
  if (proposalId === null) return "";
  return html` (<a href="/proposals/${encodeURIComponent(proposalId)}">the proposal</a>)`;
}

const SOURCE_BADGE: Record<RuleChangeView["source"], { label: string; tone: Tone }> = {
  proposal: { label: "Proposal added", tone: "ok" },
  web: { label: "Rules page", tone: "info" },
  outside: { label: "Outside heel", tone: "warn" },
};

/**
 * The rules files' history: every change, newest first, with
 * who proposed and added it, or a note that it was made outside heel, and
 * the lines it changed.
 */
export function ruleHistoryPage(props: {
  changes: readonly RuleChangeView[];
  now: Date;
  /** Admins see everyone's files and the org file. */
  everyone: boolean;
}): Html {
  return html`<h1>Rule history</h1>
    ${timeline(props.changes, props.now)}`;
}

function timeline(changes: readonly RuleChangeView[], now: Date): Html {
  if (changes.length === 0) return html`<p class="muted">No changes yet.</p>`;
  return html`<ol class="timeline" aria-label="Rules file changes">
          ${changes.map(
            (change) => html`<li class="timeline-item" data-source="${change.source}">
              <span class="timeline-dot" aria-hidden="true"></span>
              <div class="timeline-body">
                <p class="timeline-head">
                  ${badge(SOURCE_BADGE[change.source].label, SOURCE_BADGE[change.source].tone)}
                  <span class="mono">${change.file}</span>
                  <time class="muted" datetime="${change.at.toISOString()}" title="${formatUtc(change.at)}">${formatRelative(change.at, now)}</time>
                </p>
                ${who(change) !== null && html`<p class="timeline-who">${who(change)}</p>`}
                <details class="fold">
                  <summary>What changed${trusted(CHEVRON_DOWN)}</summary>
                  ${diffLines(changedOnly(change.diff) || "  (only spacing or order changed)", "What changed")}
                </details>
              </div>
            </li>`,
          )}
        </ol>`;
}
