import { pageFold } from "./approval-shell.ts";
import { type Html, html } from "./html.ts";

/** GitHub leads with the owner's gh login (#390); other services have none. */
function loginLine(login: string | undefined): Html | "" {
  if (login === undefined) return "";
  return html`<p>${login}</p>`;
}

/** With a gh login offered first, the key is the option for finer control. */
function keyIntro(login: string | undefined): string {
  if (login === undefined) return "";
  return "For finer control at GitHub: ";
}

/**
 * The field where the owner pastes a service's key, on its connection
 * request's page. The key rides with the passkey answer and goes only to
 * heel's vault; the agent never sees it.
 */
export function keyField(
  open: boolean,
  key: {
    what: string;
    url: string;
    permissions: string;
    tradeoff: string;
    login?: string;
  } | null,
  service: string,
): Html | "" {
  if (!open || key === null) return "";
  return html`<fieldset id="request-key" class="ap-key-field">
    <div class="ap-key-head">
      <label for="request-key-input">${service} key</label>
      ${pageFold(
        "Where do I get this key?",
        html`${loginLine(key.login)}<p>${keyIntro(key.login)}${key.what}. <a href="${key.url}" target="_blank" rel="noopener noreferrer">Make one</a>.</p>
          <p>${key.permissions}</p>
          <p>${key.tradeoff}</p>
          <p>Only heel keeps it. The agent never sees it.</p>`,
        "ap-hint",
      )}
    </div>
    <input
      id="request-key-input"
      name="key"
      type="password"
      autocomplete="new-password"
      data-1p-ignore
      data-lpignore="true"
      data-bwignore
      spellcheck="false"
      required
    />
  </fieldset>`;
}
