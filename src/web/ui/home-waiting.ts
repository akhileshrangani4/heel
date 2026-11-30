import { formatRelative, formatShort, middle } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_RIGHT, PENCIL_LINE } from "./icons.ts";
import { serviceLogo } from "./logos.ts";
import { EXPIRY_SHOWN_WITHIN_MS, serviceIcon } from "./pending-list.ts";
import type { Headline } from "./summary.ts";

/**
 * Home's "Needs you" list: what waits for you, each row one link to the page
 * where it is decided. Like the Approvals list, it has no approve or deny
 * controls (I-56).
 */

/** One thing waiting for you, as Home lists it. */
export type WaitingItem = {
  href: string;
  at: Date;
  /** Shown only when it is close; null when it doesn't expire. */
  expiresAt: Date | null;
} & (
  | {
      kind: "call";
      headline: Headline;
      service: { action: string | null; tool: string; account: string };
    }
  | { kind: "connection"; agent: string; service: string; provider: string }
  | { kind: "rename"; agent: string; to: string }
  | { kind: "rules"; agent: string; changes: number }
  | { kind: "recovery"; user: string }
);

/** What the waiting count is made of. */
export interface WaitingSummary {
  calls: number;
  requests: number;
  proposals: number;
  recoveries: number;
}

export function sentenceCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function waitingTotal(c: WaitingSummary): number {
  return c.calls + c.requests + c.proposals + c.recoveries;
}

/** How many waiting items Home lists before "View all". */
export const HOME_WAITING_LIMIT = 5;

/** lucide's scroll-text and key-round, for rule changes and recovery links. */
const RULES_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/></svg>`;
const KEY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/></svg>`;

function glyph(svg: string): Html {
  return html`<span class="req-icon"><span class="svc-logo svc-letter" aria-hidden="true">${trusted(svg)}</span></span>`;
}

function waitingIcon(item: WaitingItem): Html {
  switch (item.kind) {
    case "call":
      return serviceIcon(item.service);
    case "connection":
      return html`<span class="req-icon">${serviceLogo(item.provider, item.service)}</span>`;
    case "rename":
      return glyph(PENCIL_LINE);
    case "rules":
      return glyph(RULES_ICON);
    case "recovery":
      return glyph(KEY_ICON);
  }
}

function changes(n: number): string {
  if (n === 1) return "a rule change";
  return `${String(n)} rule changes`;
}

/** heel's sentence for the item, the words the page it links to leads with. */
function waitingText(item: WaitingItem): Html {
  switch (item.kind) {
    case "call":
      return html`${sentenceCase(item.headline.action)}`;
    case "connection":
      return html`Connect ${middle(item.service)}`;
    case "rename":
      return html`Rename to ${middle(item.to)}`;
    case "rules":
      return html`${sentenceCase(changes(item.changes))}`;
    case "recovery":
      return html`Recovery link`;
  }
}

/** Who asked (or who it's for), as the line under the item. */
function waitingWho(item: WaitingItem): string {
  switch (item.kind) {
    case "call":
      return item.headline.agent;
    case "connection":
    case "rename":
    case "rules":
      return item.agent;
    case "recovery":
      return item.user;
  }
}

/** "inbox-bot · 12m", and the expiry only when it is close. */
function waitingWhen(item: WaitingItem, now: Date): Html {
  const ends = item.expiresAt;
  const soon = ends !== null && ends.getTime() - now.getTime() <= EXPIRY_SHOWN_WITHIN_MS;
  const who = waitingWho(item);
  return html`<span title="${who}">${middle(who)}</span> · <time datetime="${item.at.toISOString()}" title="${formatRelative(item.at, now)}">${formatShort(now.getTime() - item.at.getTime())}</time>${
    soon &&
    ends !== null &&
    html` · <span class="home-wait-soon">${formatShort(ends.getTime() - now.getTime())} left</span>`
  }`;
}

/**
 * What waits for you, listed: each row is one link to the page where it is
 * decided. Nothing here decides anything (I-56).
 */
export function waitingList(
  waiting: { counts: WaitingSummary; items: readonly WaitingItem[] },
  now: Date,
): Html | "" {
  const items = waiting.items;
  if (items.length === 0) return "";
  const total = waitingTotal(waiting.counts);
  const shown = items.slice(0, HOME_WAITING_LIMIT);
  return html`<section class="card home-wait" aria-labelledby="wait-heading">
    <div class="home-week-head">
      <h2 id="wait-heading">Needs you <span class="req-section-count">${String(total)}</span></h2>
      ${
        total > shown.length &&
        html`<a class="home-more" href="/approvals">View all <span aria-hidden="true">→</span></a>`
      }
    </div>
    <ul class="home-wait-list">
      ${shown.map(
        (item) => html`<li>
          <a class="home-wait-row" href="${item.href}" data-kind="${item.kind}">
            ${waitingIcon(item)}
            <span class="home-wait-body">
              <span class="home-wait-text">${waitingText(item)}</span>
              <span class="home-wait-when muted">${waitingWhen(item, now)}</span>
            </span>
            <span class="req-go" aria-hidden="true">${trusted(CHEVRON_RIGHT)}</span>
          </a>
        </li>`,
      )}
    </ul>
  </section>`;
}
