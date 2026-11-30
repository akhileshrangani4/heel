import { describeProposal } from "../../proposals/describe.ts";
import { cardReason, shorten } from "./approval-shell.ts";
import { formatRelative } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_RIGHT } from "./icons.ts";
import { soonFoot } from "./requests.ts";

/** One pending proposal, as the Approvals list shows it. */
export interface ProposalCard {
  id: string;
  agent: string;
  rules: number;
  hide: number;
  workdirs: number;
  reason: string | null;
  /** `heel` when heel drafted it from your own decisions, not the agent. */
  origin: "agent" | "heel";
  createdAt: Date;
  expiresAt: Date;
}

/** lucide's scroll-text: a rules file. */
const RULES_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/></svg>`;

/**
 * Rule changes waiting for this person, on the Approvals page. Like a
 * connection request, the whole row opens it (`.req-card`).
 */
export function proposalCards(cards: readonly ProposalCard[], now: Date): Html | "" {
  if (cards.length === 0) return "";
  return html`<section class="req-section" aria-labelledby="req-rule-changes">
    <h2 id="req-rule-changes" class="req-section-title">
      Rule changes <span class="req-section-count">${String(cards.length)}</span>
    </h2>
    <ul class="req-group" aria-label="Proposed rule changes">
      ${cards.map(
        (card) => html`<li class="req req-card" data-status="pending">
          <span class="req-icon req-icon-rules">${trusted(RULES_ICON)}</span>
          <span class="req-body">
            <span class="ap-meta"><span class="muted">${formatRelative(card.createdAt, now)}</span></span>
            <a class="req-title req-link" href="/proposals/${encodeURIComponent(card.id)}"
              >${cardTitle(card)}</a
            >
            ${card.reason !== null && card.origin !== "heel" && cardReason(card.reason)}
            ${soonFoot(card.expiresAt, now)}
          </span>
          <span class="req-go" aria-hidden="true">${trusted(CHEVRON_RIGHT)}</span>
        </li>`,
      )}
    </ul>
  </section>`;
}

/** heel's own suggestion says so; an agent's says what it wants to add, and where. */
function cardTitle(card: ProposalCard): Html {
  const what = describeProposal(card.rules, card.hide, card.workdirs);
  if (card.origin === "heel") {
    return html`heel suggests <mark>${what}</mark> for ${shorten(card.agent, 12, 8)}, from your decisions`;
  }
  return html`${shorten(card.agent, 12, 8)} wants to add <mark>${what}</mark>${cardDestination(card)}`;
}

function cardDestination(card: ProposalCard): string {
  if (card.rules + card.hide > 0) return " to your rules";
  return " for its heel run";
}
