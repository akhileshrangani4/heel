import { hideEntryKey } from "../../core/rules/hide-entry.ts";
import type { RulesFileView } from "../../proposals/edit.ts";
import { hiddenCountLine } from "./hidden-count.ts";
import { hideInWords } from "./hide-words.ts";
import { type Html, html, trusted } from "./html.ts";
import { TRASH_ICON } from "./icons.ts";
import { btn } from "./shadcn/button.ts";

/** What heel hid in the viewer's accounts in the last 30 days, by entry. */
export interface HiddenHits {
  /** The viewer's own rules file, as the log names it. */
  file: string;
  /** The org rules file, as the log names it. */
  orgFile: string;
  byEntry: readonly { file: string; key: string; count: number }[];
}

export const NO_HITS: HiddenHits = { file: "", orgFile: "", byEntry: [] };

function hitsHref(file: string, key: string): string {
  return `/rules/hidden?${new URLSearchParams({ file, entry: key }).toString()}`;
}

function hitsLink(file: string, key: string, count: number, label: string): Html {
  return html`<a href="${hitsHref(file, key)}">${label}: ${String(count)} hidden</a>`;
}

/** Hits not under one of the viewer's own entries: the org file's, unjudged, or an entry since edited. */
function otherLabel(hit: { file: string; key: string }, orgFile: string): string {
  if (hit.file === "") return "Messages heel couldn't check";
  if (hit.file === orgFile) return "An org hide entry";
  return "A hide entry you've since changed";
}

/** The rules page's hide entries, and how many messages heel hid in the last 30 days. */
export function hideSection(view: RulesFileView, csrf: string, hits: HiddenHits): Html | "" {
  const total = hits.byEntry.reduce((n, h) => n + h.count, 0);
  if (view.hide.length === 0 && total === 0) return "";
  const own = new Map(
    hits.byEntry.filter((h) => h.file === hits.file).map((h) => [h.key, h.count]),
  );
  const keys = view.hide.map((h) => hideEntryKey(asObject(h.entry["email"])));
  const shown = new Set(keys);
  const others = hits.byEntry.filter((h) => h.file !== hits.file || !shown.has(h.key));
  return html`<h2>Hidden from agents</h2>
    ${hiddenCountLine(total)}
    ${
      view.hide.length !== 0 &&
      html`<ul class="rule-list">
        ${view.hide.map((h, i) => {
          const count = own.get(keys[i] ?? "") ?? 0;
          return html`<li class="rule-row">
            <span class="rule-n" aria-hidden="true">${String(i + 1)}</span>
            <div class="rule-text">
              <p class="rule-words">${hideInWords(h.entry)}</p>
              ${count > 0 && html`<p class="muted"><a href="${hitsHref(hits.file, keys[i] ?? "")}">${String(count)} hidden</a></p>`}
            </div>
            <div class="rule-actions">
              <a class="${btn("ghost", "icon-sm", "rule-remove")}" href="/rules?op=remove-hide&amp;index=${String(h.index)}&amp;csrf=${encodeURIComponent(csrf)}" aria-label="Remove hide entry ${String(i + 1)}" title="Remove hide entry ${String(i + 1)}">${trusted(TRASH_ICON)}</a>
            </div>
          </li>`;
        })}
      </ul>`
    }
    ${others.map((h) => html`<p class="muted">${hitsLink(h.file, h.key, h.count, otherLabel(h, hits.orgFile))}</p>`)}`;
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
