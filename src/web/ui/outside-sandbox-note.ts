import { OUTSIDE_SANDBOX } from "../../definitions/sandbox-choice.ts";
import { type Html, html } from "./html.ts";

/**
 * Under an account on the connections page whose owner connected it with
 * `--no-sandbox` (ADR 0011): always shown, never folded away.
 */
export function outsideSandboxNote(outside: boolean): Html | "" {
  if (!outside) return "";
  return html`<p class="conn-hint muted" data-outside-sandbox>
    It ${OUTSIDE_SANDBOX}, so it can read heel's files, including the vault.
  </p>`;
}
