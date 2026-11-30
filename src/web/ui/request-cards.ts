import { cardReason, shorten } from "./approval-shell.ts";
import { formatRelative } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_RIGHT, PENCIL_LINE } from "./icons.ts";
import { serviceLogo } from "./logos.ts";
import { soonFoot } from "./requests.ts";

/** One waiting request, as the Approvals list shows it. */
export type RequestCard = {
  id: string;
  agent: string;
  why: string | null;
  createdAt: Date;
  expiresAt: Date;
} & (
  | {
      kind: "connection";
      /** heel's words: "Gmail", "the MCP server at mcp.example.com". */
      service: string;
      /** For the service's mark. */
      provider: string;
      alias: string;
    }
  | { kind: "rename"; to: string }
);

function cardIcon(card: RequestCard): Html {
  if (card.kind === "rename") {
    return html`<span class="svc-logo svc-letter" aria-hidden="true">${trusted(PENCIL_LINE)}</span>`;
  }
  return serviceLogo(card.provider, card.alias);
}

function cardTitle(card: RequestCard): Html {
  const agent = shorten(card.agent, 12, 8);
  if (card.kind === "rename") {
    return html`${agent} wants to be called <mark>${shorten(card.to, 24, 12)}</mark>`;
  }
  return html`${agent} wants to connect <mark>${shorten(card.service, 24, 12)}</mark>`;
}

/**
 * Requests from agents waiting for this person, on the Approvals page. The
 * whole row opens the request: its title link stretches over the row
 * (`.req-card`), and anything else clickable in it sits above that.
 */
export function requestCards(cards: readonly RequestCard[], now: Date): Html | "" {
  if (cards.length === 0) return "";
  return html`<section class="req-section" aria-labelledby="req-connections">
    <h2 id="req-connections" class="req-section-title">
      Agent requests <span class="req-section-count">${String(cards.length)}</span>
    </h2>
    <ul class="req-group" aria-label="Agent requests">
      ${cards.map(
        (card) => html`<li class="req req-card" data-status="pending">
          <span class="req-icon">${cardIcon(card)}</span>
          <span class="req-body">
            <span class="ap-meta"><span class="muted">${formatRelative(card.createdAt, now)}</span></span>
            <a class="req-title req-link" href="/requests/${encodeURIComponent(card.id)}"
              >${cardTitle(card)}</a
            >
            ${card.why !== null && cardReason(card.why)}
            ${soonFoot(card.expiresAt, now)}
          </span>
          <span class="req-go" aria-hidden="true">${trusted(CHEVRON_RIGHT)}</span>
        </li>`,
      )}
    </ul>
  </section>`;
}
