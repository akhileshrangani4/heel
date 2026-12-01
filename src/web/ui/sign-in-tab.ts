import { type Html, html, trusted } from "./html.ts";

/**
 * A sign-in that opens the provider in a new tab finishes in that tab. These
 * two scripts hand the result back to the tab the person started from, over
 * a same-origin BroadcastChannel. The message carries only the account's
 * alias and the Connections address to show; never a code or a token.
 */
export const SIGN_IN_CHANNEL = "heel-sign-in";

/**
 * On the sign-in page: when the other tab says this account's sign-in
 * finished, answer so it knows it can close, then show the result here.
 */
const FOLLOW_SCRIPT = `
(() => {
  const page = document.getElementById("signin-follow");
  if (!page || typeof BroadcastChannel !== "function") return;
  const alias = page.dataset.alias;
  const channel = new BroadcastChannel("${SIGN_IN_CHANNEL}");
  channel.addEventListener("message", (event) => {
    const data = event.data || {};
    if (data.kind !== "finished" || data.alias !== alias) return;
    if (typeof data.to !== "string" || !data.to.startsWith("/connections?")) return;
    channel.postMessage({ kind: "shown", alias });
    location.assign(data.to);
  });
})();
`;

/**
 * In the provider's tab: tell the sign-in page, and if it answers, say this
 * tab can go. With no answer (that tab was closed, or no BroadcastChannel),
 * show the result here instead.
 */
const FINISH_SCRIPT = `
(() => {
  const page = document.getElementById("signin-finish");
  if (!page) return;
  const alias = page.dataset.alias;
  const to = page.dataset.to;
  // Off the callback address: a reload must not finish the sign-in again,
  // and its one-time code shouldn't sit in the address bar or history.
  history.replaceState(null, "", to);
  if (typeof BroadcastChannel !== "function") { location.replace(to); return; }
  const channel = new BroadcastChannel("${SIGN_IN_CHANNEL}");
  const timer = setTimeout(() => location.replace(to), 1500);
  channel.addEventListener("message", (event) => {
    const data = event.data || {};
    if (data.kind !== "shown" || data.alias !== alias) return;
    clearTimeout(timer);
    page.querySelector("[data-note]").textContent = page.dataset.done;
    window.close();
  });
  channel.postMessage({ kind: "finished", alias, to });
})();
`;

/** Added to the sign-in page, so it follows the sign-in when it finishes in the other tab. */
export function followSignIn(alias: string): Html {
  return html`<div id="signin-follow" data-alias="${alias}" hidden></div>
    <script>${trusted(FOLLOW_SCRIPT)}</script>`;
}

/** What the provider's tab shows once the sign-in finished, while it hands the result back. */
export function signInFinishedPage(props: { alias: string; to: string; connected: boolean }): Html {
  let done = "Sign-in didn't finish. Your other heel tab says why.";
  if (props.connected) done = `${props.alias} is connected. You can close this tab.`;
  return html`<div id="signin-finish" data-alias="${props.alias}" data-to="${props.to}" data-done="${done}">
      <p data-note role="status" aria-live="polite">Finishing sign-in…</p>
      <p class="muted"><a href="${props.to}">Open Connections</a></p>
    </div>
    <script>${trusted(FINISH_SCRIPT)}</script>`;
}
