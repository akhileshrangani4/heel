import { describeProposal } from "../../proposals/describe.ts";
import type { ProposalPreview } from "../../proposals/preview.ts";
import type { RuleProposalStatus } from "../../store/proposals.ts";
import {
  actionBar,
  approvalShell,
  cardReason,
  codeChip,
  type Dock,
  pageFold,
  quote,
  shorten,
  technical,
} from "./approval-shell.ts";
import { ceremonyButton } from "./ceremony.ts";
import { type DeliveryView, deliveryLines } from "./delivery-lines.ts";
import { diffLines } from "./diff-lines.ts";
import { formatRelative, plural } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { CHEVRON_RIGHT } from "./icons.ts";
import { type FormTarget, notice, postForm, time } from "./layout.ts";
import { expiryBadge, soonFoot } from "./requests.ts";
import { btn } from "./shadcn/button.ts";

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

export interface ProposalPageProps {
  id: string;
  agent: string;
  status: RuleProposalStatus;
  reason: string | null;
  /** `heel` when heel drafted it from the owner's decisions: `agent` didn't ask. */
  origin: "agent" | "heel";
  /** The file the rules go into, relative to heel's home: `rules/alice.yaml`. */
  file: string;
  /** Each rule as heel will write it, and in plain words. */
  rules: readonly { yaml: string; words: string; why: string | null }[];
  /** Hide entries, added to the end of the file's `hide:` list. */
  hide: readonly { yaml: string; words: string; why: string | null }[];
  /**
   * Directories the agent asks its own `heel run` to work in: `path` as the
   * agent wrote it, `stored` as heel would store it (symlinks followed), or
   * null when it can't be added.
   */
  workdirs: readonly { path: string; stored: string | null; why: string | null }[];
  createdAt: Date;
  expiresAt: Date;
  decision: { by: string; at: Date } | null;
  now: Date;
  /** What adding them would do to the file now, or why it can't be done. */
  effect:
    | {
        ok: true;
        /** Hash of the file shown: adding signs this, so a later edit can't slip in. */
        sha: string;
        existing: number;
        existingNames: readonly string[];
        /** For heel's suggestions: the rule it goes right before, and how many rules stay above it. */
        placedBefore?: { rule: string; above: number } | null;
        diff: string;
      }
    | Extract<ProposalPreview, { ok: false }>;
  reject: FormTarget;
  /** `applied` or `rejected` just now, for the notice at the top. */
  outcome: "applied" | "rejected" | null;
  /** Phones: pin the action bar to the bottom, or keep it in the panel. */
  dock?: Dock;
  /** The viewer's own notifications about this request; null or left out shows none. */
  deliveries?: readonly DeliveryView[] | null;
}

function effectView(props: ProposalPageProps): Html {
  const { effect } = props;
  if (!effect.ok) {
    return notice(
      "error",
      html`<p><strong>This can't be added as it is.</strong></p>
      <p>${effect.message}</p>`,
    );
  }
  const hiding = hidingNote(props);
  const before = placementNote(props, effect);
  const workdirs = workdirNote(props);
  // The diff is shown once, by the caller, in Details › Technical.
  return html`${before}${hiding}${workdirs}`;
}

type Effect = Extract<ProposalPageProps["effect"], { ok: true }>;

function hidingNote(props: ProposalPageProps): Html | "" {
  if (props.hide.length === 0) return "";
  return html`<p>
          The hide ${entriesGo(props.hide.length)} at the end of
          ${props.file}'s hide list. Hiding only takes email away from your agents: matching
          messages drop out of what they read, and fetching, replying to or deleting one is
          denied.
        </p>`;
}

function entriesGo(n: number): string {
  if (n === 1) return "entry goes";
  return "entries go";
}

/** Where the rules go in the file, and what that means for the rules already there. */
function placementNote(props: ProposalPageProps, effect: Effect): Html | "" {
  if (props.rules.length === 0) return "";
  const placed = effect.placedBefore ?? null;
  if (placed !== null) {
    return html`<p>
          It goes right before <strong>${placed.rule}</strong>, the rule that asked about these
          requests, and keeps that rule's conditions, so it only decides requests that rule would
          have asked you about. ${rulesAbove(placed.above)}
        </p>`;
  }
  if (effect.existing === 0) {
    return html`<p>${props.file} has no rules yet, so these become its first.</p>`;
  }
  return html`<p>
          They go <strong>first</strong> in ${props.file}, before your ${plural(effect.existing, "rule")}${
            effect.existingNames.length > 0 && html` (${effect.existingNames.join(", ")})`
          }. The first rule that matches decides, so a call these match is decided by them, even
          one your own rules would have asked about or denied.
        </p>`;
}

function rulesAbove(above: number): string {
  if (above === 0) return "No rule comes before it.";
  return `Your ${plural(above, "rule")} above it still decide first.`;
}

function workdirNote(props: ProposalPageProps): Html | "" {
  if (props.workdirs.length === 0) return "";
  return html`<p>
          Commands ${props.agent} runs with heel run may then start in, and change files in,
          ${foldersWord(props.workdirs.length)}, using only the accounts
          your rules allow. Its other workdirs stay as they are.
        </p>`;
}

function foldersWord(n: number): string {
  if (n === 1) return "this folder";
  return "these folders";
}

/** Pure: the add button's words, for what this proposal holds. */
function addLabel(props: ProposalPageProps): string {
  const kinds = [props.rules.length, props.hide.length, props.workdirs.length].filter((n) => n > 0);
  if (kinds.length > 1) return "Add these changes";
  if (props.rules.length > 0) return "Add these rules";
  if (props.hide.length > 0) return "Add to the hide list";
  if (props.workdirs.length === 1) return "Add this workdir";
  return "Add these workdirs";
}

function title(props: ProposalPageProps): Html {
  const what = describeProposal(props.rules.length, props.hide.length, props.workdirs.length);
  const agent = shorten(props.agent, 12, 8);
  switch (props.status) {
    case "applied":
      return html`Added ${what}`;
    case "rejected":
      return html`Rejected`;
    case "expired":
      return html`Expired`;
    case "superseded":
      return html`Replaced by a newer proposal`;
    case "pending":
      if (props.origin === "heel") return html`heel suggests <mark>${what}</mark>`;
      return html`${agent} wants to add <mark>${what}</mark>`;
  }
}

/** Pure: one plain line of where the rules go, for Details. */
function placement(props: ProposalPageProps): string | null {
  const { effect } = props;
  if (!effect.ok || props.rules.length === 0) return null;
  const placed = effect.placedBefore ?? null;
  if (placed !== null) return `Right before ${placed.rule}.`;
  if (effect.existing === 0) return "They're the first rules in the file.";
  return `First, before your ${plural(effect.existing, "rule")}.`;
}

/** The one line of why above the fold: the agent's reason, or its only entry's reason. */
function said(props: ProposalPageProps): string | null {
  if (props.origin === "heel") return null;
  if (props.reason !== null) return props.reason;
  const all = [...props.rules, ...props.hide, ...props.workdirs];
  if (all.length !== 1) return null;
  return all[0]?.why ?? null;
}

/**
 * Details: at most four plain rows (where they go, the agent's full words,
 * its full name when the title cut it), then Technical: the file, the YAML,
 * the diff, ids and times.
 */
function proposalDetails(props: ProposalPageProps): Html {
  const place = placement(props);
  const words = said(props);
  const pending = props.status === "pending" && props.expiresAt > props.now;
  const changesFile = props.rules.length + props.hide.length > 0;
  const effect = props.effect;
  const reasons = [...props.rules, ...props.hide, ...props.workdirs].filter(
    (r) => r.why !== null && r.why !== words,
  );
  return pageFold(
    "Details",
    html`<dl class="facts ap-facts-list">
        ${place !== null && html`<dt>Goes</dt><dd>${place}</dd>`}
        ${
          shorten(props.agent, 12, 8) !== props.agent &&
          html`<dt>Agent</dt><dd>${codeChip(props.agent, `agent-${props.id}`)}</dd>`
        }
        ${
          props.origin === "heel" &&
          html`<dt>From</dt><dd>heel drafted this from requests you decided.</dd>`
        }
      </dl>
      ${technical(html`<dl class="facts ap-facts-list">
          <dt>File</dt>
          <dd>${codeChip(props.file, `file-${props.id}`)}</dd>
          <dt>Proposal</dt>
          <dd>${codeChip(props.id, `id-${props.id}`)}</dd>
          <dt>Asked</dt>
          <dd>${time(props.createdAt)}</dd>
          ${decidedOrExpires(props)}
        </dl>
        ${reasons.map((r) => html`<p><span class="muted">${props.agent} says: </span>${r.why}</p>`)}
        ${[...props.rules, ...props.hide].map((r) => html`<pre class="mono">${r.yaml}</pre>`)}
        ${pending && effectView(props)}
        ${pending && effect.ok && changesFile && diffLines(effect.diff)}`)}`,
  );
}

function decidedOrExpires(props: ProposalPageProps): Html {
  if (props.decision === null) return html`<dt>Expires</dt><dd>${time(props.expiresAt)}</dd>`;
  return html`<dt>Decided</dt><dd>By ${props.decision.by}, ${time(props.decision.at)}</dd>`;
}

/** The content: each rule and hide entry in words, and each workdir. */
function changesView(props: ProposalPageProps): Html {
  const items = [...props.rules, ...props.hide];
  const words =
    items.length !== 0 &&
    html`<ul class="ap-items" aria-label="Proposed rules">
          ${items.map((r) => html`<li><p class="rule-words">${r.words}</p></li>`)}
        </ul>`;
  const workdirs =
    props.workdirs.length !== 0 &&
    html`<ul class="ap-items" aria-label="Proposed workdirs">
          ${props.workdirs.map(
            (dir) => html`<li>
              <p>${props.agent} may run commands with heel run in <code>${dir.stored ?? dir.path}</code></p>
              ${
                dir.stored !== null &&
                dir.stored !== dir.path.replace(/(.)[\\/]$/, "$1") &&
                html`<p class="muted">
                      ${props.agent} asked for <code>${dir.path}</code>, which leads to this
                      folder. This is the one you're adding.
                    </p>`
              }
            </li>`,
          )}
        </ul>`;
  return html`${words}${workdirs}<div class="ap-folds">${proposalDetails(props)}</div>`;
}

/** One proposal: what the agent asks for, what it would change, and the controls. */
export function proposalPage(props: ProposalPageProps): Html {
  const changesFile = props.rules.length + props.hide.length > 0;
  const pending = props.status === "pending" && props.expiresAt > props.now;
  const helpId = "proposal-passkey";
  const decide =
    pending &&
    html`<section class="ap-decide" aria-label="Decide">
        ${!props.effect.ok && effectView(props)}
        ${actionBar({
          yes: addButton(props, helpId),
          no: postForm(
            props.reject,
            {},
            html`<button type="submit" class="${btn("outline")}">Reject</button>`,
          ),
          helpId,
          help: "Your passkey confirms it. Nothing changes until then.",
        })}
      </section>
      ${deliveryLines(props.deliveries ?? null, props.now)}`;
  const done =
    props.status === "applied" &&
    changesFile &&
    html`<p class="ap-next-action"><a class="${btn("outline")}" href="/rules/history">See the rule history</a></p>`;
  return approvalShell({
    kind: "rules",
    crumb: "",
    dock: props.dock ?? "pinned",
    title: title(props),
    ...(pending && {
      quote: quote(props.agent, said(props)),
      status: expiryBadge(props.expiresAt, props.now),
    }),
    side: html`${decide}${done}`,
    main: changesView(props),
  });
}

/** Adding signs the file as shown; a proposal that can't be added has no add button. */
function addButton(props: ProposalPageProps, helpId: string): Html | "" {
  if (!props.effect.ok) return "";
  return ceremonyButton({
    callback: { handler: "applyRules" },
    intent: "apply-rules",
    label: addLabel(props),
    tone: "primary",
    binding: { proposalId: props.id, sha: props.effect.sha },
    describedBy: helpId,
  });
}
