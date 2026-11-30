import { formatRelative, formatUtc } from "./format.ts";
import { type Html, html } from "./html.ts";
import { badge, scrollRegion } from "./layout.ts";

/**
 * What one hide entry hid in the owner's accounts in the last 30 days, with
 * the sender and subject heel read just now (ADR 0010). Only the account's
 * owner sees it. "Unhide this sender" opens a rules change to confirm with a
 * passkey, and is offered only on entries in the owner's own file.
 */

export interface HiddenItemView {
  account: string;
  verdict: "matched" | "uncertain";
  hiddenAt: Date;
  headers:
    | { kind: "found"; from: string | null; subject: string | null }
    | { kind: "gone" }
    | { kind: "unavailable" };
  /** The Rules page link that leaves this sender out, when the owner can; null otherwise. */
  unhide: string | null;
}

export interface HiddenPageProps {
  /** The entry in words; null when it's no longer in any rules file. */
  entry: string | null;
  /** The file the entry is in, as the history names it. */
  file: string;
  /** Messages heel couldn't check, which no entry hid. */
  unjudged: boolean;
  items: readonly HiddenItemView[];
  now: Date;
}

const VERDICT_BADGE: Record<HiddenItemView["verdict"], Html> = {
  matched: badge("matched", "muted"),
  uncertain: badge("uncertain", "warn"),
};

function heading(props: HiddenPageProps): Html {
  if (props.unjudged) {
    return html`<p>Messages heel couldn't check, so it hid them.</p>`;
  }
  if (props.entry === null) {
    return html`<p>A hide entry in <span class="mono">${props.file}</span> that has since changed.</p>`;
  }
  return html`<p>${props.entry}</p>
    <p class="muted mono">${props.file}</p>`;
}

function message(item: HiddenItemView): Html {
  if (item.headers.kind === "gone")
    return html`<span class="muted">No longer in the mailbox</span>`;
  if (item.headers.kind === "unavailable") {
    return html`<span class="muted">heel couldn't read it just now</span>`;
  }
  return html`<strong>${item.headers.subject ?? "(no subject)"}</strong><span class="cell-sub">${item.headers.from ?? "(no sender)"}</span>`;
}

function unhideLink(item: HiddenItemView): Html | "" {
  if (item.unhide === null) return "";
  return html`<span class="cell-sub"><a href="${item.unhide}">Unhide this sender</a></span>`;
}

export function hiddenPage(props: HiddenPageProps): Html {
  return html`<h1>What heel hid</h1>
    ${heading(props)}
    <p class="muted">The last 30 days, in your accounts. Only you see this.</p>
    ${props.items.length === 0 && html`<p class="muted">Nothing hidden in the last 30 days.</p>`}
    ${
      props.items.length !== 0 &&
      scrollRegion(
        "Hidden messages",
        html`<table class="data rows-table">
          <caption class="visually-hidden">Hidden messages</caption>
          <thead>
            <tr><th scope="col">Message</th><th scope="col">Account</th><th scope="col">Hidden</th></tr>
          </thead>
          <tbody>
            ${props.items.map(
              (item) => html`<tr>
                <td>${message(item)}${unhideLink(item)}</td>
                <td>${item.account}</td>
                <td>${VERDICT_BADGE[item.verdict]}<span class="cell-sub"><time datetime="${item.hiddenAt.toISOString()}" title="${formatUtc(item.hiddenAt)}">${formatRelative(item.hiddenAt, props.now)}</time></span></td>
              </tr>`,
            )}
          </tbody>
        </table>`,
      )
    }
    <p><a href="/rules">Back to rules</a></p>`;
}
