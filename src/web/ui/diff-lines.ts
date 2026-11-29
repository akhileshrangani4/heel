import { type Html, html } from "./html.ts";

/** A diff line's sign, as its kind and in words for screen readers; any other line is unchanged. */
export const DIFF_SIGNS: Readonly<Record<string, { op: "add" | "remove"; word: string }>> = {
  "+": { op: "add", word: "Added" },
  "-": { op: "remove", word: "Removed" },
};

/** `lineDiff`'s output ("+ line", "- line", "  line") in the rules page's diff style. */
export function diffLines(diff: string, label = "The file after the change"): Html {
  const lines = diff.replace(/\n$/, "").split("\n");
  return html`<ul class="diff" aria-label="${label}">
    ${lines.map((line) => {
      const sign = line.slice(0, 1);
      return html`<li data-op="${DIFF_SIGNS[sign]?.op ?? "same"}"><span class="sign" aria-hidden="true">${sign.trim()}</span>${line.slice(2)}</li>`;
    })}
  </ul>`;
}
