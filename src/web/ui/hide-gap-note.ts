import { type Html, html } from "./html.ts";
import { btn } from "./shadcn/button.ts";

/**
 * Under an account on the connections page: the owner's hide entries can't
 * reach into some of its responses (I-46), with "See which" listing them.
 * Information only; nothing here changes a decision.
 */
export function hideGapNote(operations: readonly string[]): Html | "" {
  const n = operations.length;
  if (n === 0) return "";
  let said = `Your rules can't hide anything in ${n} of this account's responses. Agents see them in full.`;
  if (n === 1) {
    said =
      "Your rules can't hide anything in 1 of this account's responses. Agents see it in full.";
  }
  return html`<div class="conn-hint" data-hide-gap>
    <p class="muted">${said}</p>
    <details>
      <summary class="${btn("link", "xs", "px-0")}">See which</summary>
      <ul class="plain-list text-xs">
        ${operations.map((op) => html`<li class="mono">${op}</li>`)}
      </ul>
    </details>
  </div>`;
}
