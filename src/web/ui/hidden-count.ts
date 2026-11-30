import { type Html, html } from "./html.ts";

/** "8 messages hidden from agents in the last 30 days", or nothing when heel hid none. */
export function hiddenCountLine(count: number): Html | "" {
  if (count === 0) return "";
  let what = `${String(count)} messages`;
  if (count === 1) what = "1 message";
  return html`<p class="muted">${what} hidden from agents in the last 30 days.</p>`;
}
