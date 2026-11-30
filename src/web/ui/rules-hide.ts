import type { RulesFileView } from "../../proposals/edit.ts";
import { hiddenCountLine } from "./hidden-count.ts";
import { hideInWords } from "./hide-words.ts";
import { type Html, html, trusted } from "./html.ts";
import { TRASH_ICON } from "./icons.ts";
import { btn } from "./shadcn/button.ts";

/** The rules page's hide entries, and how many messages heel hid in the last 30 days. */
export function hideSection(view: RulesFileView, csrf: string, hidden: number): Html | "" {
  if (view.hide.length === 0 && hidden === 0) return "";
  return html`<h2>Hidden from agents</h2>
    ${hiddenCountLine(hidden)}
    ${
      view.hide.length !== 0 &&
      html`<ul class="rule-list">
        ${view.hide.map(
          (h, i) => html`<li class="rule-row">
            <span class="rule-n" aria-hidden="true">${String(i + 1)}</span>
            <div class="rule-text"><p class="rule-words">${hideInWords(h.entry)}</p></div>
            <div class="rule-actions">
              <a class="${btn("ghost", "icon-sm", "rule-remove")}" href="/rules?op=remove-hide&amp;index=${String(h.index)}&amp;csrf=${encodeURIComponent(csrf)}" aria-label="Remove hide entry ${String(i + 1)}" title="Remove hide entry ${String(i + 1)}">${trusted(TRASH_ICON)}</a>
            </div>
          </li>`,
        )}
      </ul>`
    }`;
}
