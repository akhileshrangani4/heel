import { ONE_OPEN } from "./approval-fold.ts";
import { ICONS } from "./approval-icons.ts";
import type { ApprovalRequestView } from "./approval-request.ts";
import { actionBar } from "./approval-shell.ts";
import { ruleWords } from "./approval-words.ts";
import { type CeremonyCallback, ceremonyButton } from "./ceremony.ts";
import { flag, type Html, html, trusted } from "./html.ts";
import type { PauseNotice } from "./layout.ts";

/**
 * Standing approval lengths offered to the approver. The longest one is what
 * the page and the docs promise; the store's 90-day hard cap is a
 * backstop above it, never an option.
 */
export const STANDING_DURATIONS = [
  { value: "1h", label: "1 hour" },
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
] as const;
/** The longest standing approval a person can pick, in days. */
export const STANDING_LONGEST_DAYS = 30;

/**
 * Approving for longer, as the options inside the menu on Approve once.
 * The narrowest choice, this exact call, is the default; the broad one says
 * what it covers and is marked. Ends early if the rule changes, at most 30
 * days (the store keeps the hard cap).
 */
function allowAgainOptions(
  request: ApprovalRequestView,
  fieldsetId: string,
  locked: boolean,
): Html {
  const scope = (value: string, label: Html | string, broad: boolean, checked: boolean) =>
    html`<label class="choice${broad && " is-broad"}" for="${fieldsetId}-${value}">
      <input type="radio" id="${fieldsetId}-${value}" name="scope" value="${value}"${flag("checked", checked)} />
      <span>${label}${broad && html` <span class="ap-broad">Broad</span>`}</span>
    </label>`;
  return html`<fieldset id="${fieldsetId}" class="ap-allow"${flag("disabled", locked)}>
    <legend>Approve</legend>
    ${scope("once", "Just this once", false, true)}
    ${scope("exact_call", "This exact call, and again without asking", false, false)}
    ${scope("rule", html`Any call the rule ${ruleWords(request.rule)} covers`, true, false)}
    ${request.runId !== null && scope("run", "Any call that rule covers in this run", true, false)}
    <div class="ap-pills" role="radiogroup" aria-label="For how long">
      ${STANDING_DURATIONS.map(
        (d) => html`<label class="ap-pill" for="${fieldsetId}-for-${d.value}">
          <input type="radio" id="${fieldsetId}-for-${d.value}" name="duration" value="${d.value}"${flag("checked", d.value === "1d")} />
          <span>${d.label}</span>
        </label>`,
      )}
    </div>
    <p class="muted ap-note">Ends sooner if the rule changes; at most ${STANDING_LONGEST_DAYS} days${request.runId !== null && "; a run, at most a day"}.</p>
  </fieldset>`;
}

/** What an allow button says for a scope and length. */
export function allowLabel(scope: "exact_call" | "rule" | "run", duration: string): string {
  const length = STANDING_DURATIONS.find((d) => d.value === duration)?.label ?? duration;
  if (scope === "exact_call") return `Allow for ${length}`;
  if (scope === "rule") return `Allow all for ${length}`;
  return `Allow run for ${length}`;
}

/** The run scope only exists for a call made inside a run. */
function scopesFor(request: ApprovalRequestView): readonly ("exact_call" | "rule" | "run")[] {
  if (request.runId === null) return ["exact_call", "rule"];
  return ["exact_call", "rule", "run"];
}

/**
 * One allow button per choice, each with its own fixed options, so what the
 * passkey signs is what the button says, by construction (I-56). CSS shows
 * only the one matching the radios; the radios themselves sign nothing.
 */
function allowButtons(
  request: ApprovalRequestView,
  onDecide: CeremonyCallback,
  helpId: string,
  locked: boolean,
): Html {
  const binding = { approvalId: request.id, callHash: request.callHash };
  return html`${scopesFor(request).map((scope) =>
    STANDING_DURATIONS.map((d) => {
      const id = `allow-${request.id}-${scope}-${d.value}`;
      return html`<span class="ap-allow-btn" data-scope="${scope}" data-duration="${d.value}">
        ${ceremonyButton({
          callback: onDecide,
          intent: "approve-standing",
          label: allowLabel(scope, d.value),
          tone: "primary",
          binding,
          disabled: locked,
          describedBy: helpId,
          optionsFrom: id,
        })}
        <fieldset id="${id}" hidden>
          <input type="hidden" name="scope" value="${scope}" />
          <input type="hidden" name="duration" value="${d.value}" />
        </fieldset>
      </span>`;
    }),
  )}`;
}

/**
 * The decision: Deny and Approve once side by side, pinned to the bottom of
 * a phone screen while the request waits. Approving for longer is a menu on
 * Approve once (variant A): one extra step, the narrowest choice first. The
 * passkey sentence is read out with the buttons (aria-describedby).
 */
export function decisionControls(
  request: ApprovalRequestView,
  pause: PauseNotice | null,
  onDecide: CeremonyCallback,
): Html | "" {
  // Only a waiting request can be decided; an expired one shows no controls (I-55).
  // Approving in a paused scope is refused (I-61); denying only tightens, so it stays open.
  if (request.status !== "pending") return "";
  const approveLocked = pause !== null;
  const helpId = `decide-help-${request.id}`;
  const binding = { approvalId: request.id, callHash: request.callHash };
  const once = ceremonyButton({
    callback: onDecide,
    intent: "approve-once",
    label: "Approve once",
    tone: "primary",
    binding,
    disabled: approveLocked,
    describedBy: helpId,
  });
  return html`<section class="ap-decide" aria-labelledby="decide-${request.id}">
    <h2 id="decide-${request.id}" class="visually-hidden">Decide</h2>
    ${actionBar({
      yes: approveButton(request, onDecide, once, helpId, approveLocked),
      no: ceremonyButton({
        callback: onDecide,
        intent: "deny",
        label: "Deny",
        tone: "danger",
        binding,
        describedBy: helpId,
      }),
      helpId,
      help: "Your passkey confirms every decision. Nothing runs until you approve.",
    })}
    ${
      request.origin === "org" &&
      html`<p class="muted ap-note">An org rule asked: only an org admin can approve it, once.</p>`
    }
  </section>`;
}

/**
 * One primary button that always says what it does: Approve once by default;
 * choosing to allow it again swaps in the allow button, labelled with that
 * choice. The menu goes back to "Just this once" when it closes. An org rule
 * can only be approved once, so it has no menu.
 */
function approveButton(
  request: ApprovalRequestView,
  onDecide: CeremonyCallback,
  once: Html,
  helpId: string,
  locked: boolean,
): Html {
  if (request.origin === "org") return once;
  return html`<span class="ap-split">
          ${once}
          ${allowButtons(request, onDecide, helpId, locked)}
          <details class="ap-split-menu" name="${ONE_OPEN}" data-heel-reset>
            <summary class="ap-split-toggle" aria-label="Approve for longer">${trusted(ICONS.chevron)}</summary>
            <div class="ap-menu">${allowAgainOptions(request, `standing-${request.id}`, locked)}</div>
          </details>
        </span>`;
}
