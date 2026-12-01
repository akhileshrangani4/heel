import { pageFold } from "./approval-shell.ts";
import { type Html, html } from "./html.ts";

/** For a service that uses a key: what key it takes and where to make it. */
export interface KeyPrompt {
  what: string;
  url: string;
  permissions: string;
  tradeoff: string;
  login?: string;
}

function makeOne(key: KeyPrompt): Html {
  const line = html`${key.what}. <a href="${key.url}" target="_blank" rel="noopener noreferrer">Make one</a>.`;
  if (key.login === undefined) return html`<p>${line}</p>`;
  return html`<p>${key.login}</p><p>For finer control at GitHub: ${line}</p>`;
}

/**
 * The field where the owner pastes a service's key, on its connection
 * request's page. The key rides with the passkey answer and goes only to
 * heel's vault; the agent never sees it.
 */
export function keyField(open: boolean, key: KeyPrompt | null, service: string): Html | "" {
  if (!open || key === null) return "";
  return html`<fieldset id="request-key" class="ap-key-field">
    <div class="ap-key-head">
      <label for="request-key-input">${service} key</label>
      ${pageFold(
        "Where do I get this key?",
        html`${makeOne(key)}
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
