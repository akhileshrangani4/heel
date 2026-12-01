import { type Html, html, trusted } from "./html.ts";
import type { FormTarget } from "./layout.ts";
import { btn } from "./shadcn/button.ts";
import { followSignIn } from "./sign-in-tab.ts";

export interface LoopbackSignInProps {
  alias: string;
  /** Google's sign-in page for this sign-in. */
  google: string;
  /** Where a pasted address goes. */
  paste: FormTarget;
  state: string;
  /**
   * heel's approval page isn't on localhost, so heel almost certainly runs on
   * another machine and Google's last page won't load: lead with the paste.
   */
  remote: boolean;
}

/**
 * Paste and finish: reads the copied address from the clipboard and sends it
 * if it's this sign-in's. The server checks it again either way. Without
 * clipboard access (refused, or an older browser) it points at the box.
 */
const PASTE_SCRIPT = `
(() => {
  const button = document.getElementById("paste-finish");
  const form = document.getElementById("paste-form");
  const input = document.getElementById("address");
  const note = document.getElementById("paste-note");
  if (!button || !form || !input || !note) return;
  const state = form.querySelector("input[name=state]").value;
  // The loopback address anywhere in what was copied: some browsers add
  // invisible marks or drop the scheme.
  const find = (text) => {
    const all = text.match(/(https?:\\/\\/)?(127\\.0\\.0\\.1|localhost):\\d+\\/?\\?[^\\s"'<>]*/gi) || [];
    return all.find((address) => address.includes("state=" + state)) || all[0] || null;
  };
  const manual = (message) => {
    note.textContent = message;
    input.focus();
  };
  button.addEventListener("click", async () => {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      manual("Paste it in the box, then choose Finish.");
      return;
    }
    let text = "";
    try { text = await navigator.clipboard.readText(); } catch {
      manual("heel couldn't read your clipboard. Paste it in the box, then choose Finish.");
      return;
    }
    const address = find(text);
    if (address === null) {
      manual("That isn't Google's last address. Copy the one starting http://127.0.0.1.");
      return;
    }
    if (!address.includes("state=" + state)) {
      manual("That's from an older sign-in. Use the Google tab this page opened.");
      return;
    }
    input.value = address;
    // Older Safari has no requestSubmit; the box is filled, so submit() is safe.
    if (form.requestSubmit) form.requestSubmit(); else form.submit();
  });
})();
`;

function pasteForm(props: LoopbackSignInProps): Html {
  return html`<form id="paste-form" method="post" action="${props.paste.action}" class="paste-form">
    <input type="hidden" name="csrf" value="${props.paste.csrfToken}" />
    <input type="hidden" name="state" value="${props.state}" />
    <p><button type="button" id="paste-finish" class="${btn()}">Paste and finish</button></p>
    <p id="paste-note" class="muted" role="status" aria-live="polite"></p>
    <label for="address">Or paste it here</label>
    <input
      id="address"
      name="address"
      required
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      inputmode="url"
      placeholder="http://127.0.0.1:…/?state=…&code=…"
    />
    <button type="submit" class="${btn("outline")}">Finish</button>
  </form>`;
}

/** The one button that matters, and Google's unverified-app warning in a line. */
function googleButton(props: LoopbackSignInProps): Html {
  return html`<p>
      <a class="${btn()}" href="${props.google}" target="_blank" rel="noopener noreferrer"
        >Continue to Google</a
      >
    </p>
    <p class="muted">
      If Google says heel isn't verified, choose <strong>Advanced</strong>, then
      <strong>Go to heel</strong>.
    </p>`;
}

/** Off heel's host Google's last page can't load: the person copies its address back here. */
function remoteSteps(props: LoopbackSignInProps): Html {
  return html`<ol class="steps">
    <li><p>Sign in on Google, in the new tab.</p>${googleButton(props)}</li>
    <li>
      <p>Google ends on a page that won't load. Copy its address (it starts <code>http://127.0.0.1</code>).</p>
    </li>
    <li>${pasteForm(props)}</li>
  </ol>`;
}

/** On heel's host the sign-in finishes by itself; the paste is there if it doesn't. */
function localSteps(props: LoopbackSignInProps): Html {
  return html`<p>Google opens in a new tab. When you're done there, ${props.alias} connects.</p>
    ${googleButton(props)}
    <details class="signin-help">
      <summary>Google's last page didn't load?</summary>
      <p class="muted">Copy its address (it starts <code>http://127.0.0.1</code>), then:</p>
      ${pasteForm(props)}
    </details>`;
}

/**
 * Signing a Gmail or Calendar account in with heel's built-in Google client.
 * Google sends the browser back to a loopback address on heel's host. On that
 * machine the sign-in finishes by itself; anywhere else the address can't
 * load, and the person copies it back here.
 */
export function loopbackSignInPage(props: LoopbackSignInProps): Html {
  let body = localSteps(props);
  if (props.remote) body = remoteSteps(props);
  return html`<h1>Connect ${props.alias}</h1>
    ${body}
    <p class="muted">Expires in 10 minutes. <a href="/connections">Back</a></p>
    <script>${trusted(PASTE_SCRIPT)}</script>
    ${followSignIn(props.alias)}`;
}
