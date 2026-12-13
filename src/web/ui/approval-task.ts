import { type Folds, fold } from "./approval-fold.ts";
import { ICONS } from "./approval-icons.ts";
import type { ApprovalRequestView } from "./approval-request.ts";
import { sentenceCase } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { actionPhrase, toolPhrase } from "./summary.ts";

/** Earlier steps' decisions, in words. */
const DONE_WORDS: Readonly<Record<string, string>> = {
  allow: "Allowed",
  approved: "You approved",
  standing: "Allowed",
  grant: "Allowed",
  ask: "Asked you",
  deny: "Denied",
  denied: "You denied",
  paused: "Stopped",
  error: "Failed",
  unknown: "Unknown",
};

/** One small line near the top, only for a step of a longer task (code mode). */
export function taskRow(request: ApprovalRequestView): Html | "" {
  const script = request.script;
  if (script === null) return "";
  return html`<p class="ap-taskrow">
    <span class="ap-taskrow-icon">${trusted(ICONS.steps)}</span>
    <span>Part of a longer task: step ${String(script.before.length + 1)}</span>
    <a href="#task-${request.id}">See steps</a>
  </p>`;
}

/**
 * The longer task this call is a step of (code mode, C3): the steps already
 * done, in plain words, and the agent's code in a closed fold for audit.
 * Every step is checked by the rules on its own, whatever the code says.
 */
export function taskView(
  request: ApprovalRequestView,
  background: boolean,
  folds: Folds,
): Html | "" {
  const script = request.script;
  if (script === null) return "";
  const id = `task-${request.id}`;
  const step = (tool: string, account: string) =>
    html`${sentenceCase(toolPhrase(tool))}${account !== request.account && html` <span class="muted">on ${account}</span>`}`;
  return html`<section class="ap-task" id="${id}" aria-labelledby="${id}-title">
    <h2 id="${id}-title" class="visually-hidden">Part of a longer task</h2>
    <ol class="ap-steps">
      ${script.before.map(
        (c) =>
          html`<li><span>${step(c.tool, c.account)}</span> <span class="ap-step-done">${DONE_WORDS[c.decision] ?? c.decision}</span></li>`,
      )}
      <li class="is-now"><span>${sentenceCase(actionPhrase(request.action, request.tool))}</span> <span class="ap-step-done">This step</span></li>
    </ol>
    ${
      background &&
      request.status === "pending" &&
      html`<p class="ap-note">Approve to retry this step. Later steps may ask again. Deny ends the task.</p>`
    }
    ${fold(
      folds,
      "code",
      false,
      html`The agent's code`,
      html`<pre class="body mono">${script.code}</pre>
        ${script.truncated && html`<p class="muted ap-note">Cut here: too long to keep.</p>`}`,
      "ap-fold ap-code-fold",
      true,
    )}
  </section>`;
}
