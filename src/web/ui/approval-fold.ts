import { ICONS } from "./approval-icons.ts";
import { flag, type Html, html, trusted } from "./html.ts";

/** The chevron at the right of every fold's summary; CSS turns it when the fold is open. */
export const CHEV = html`<span class="chev">${trusted(ICONS.chevron)}</span>`;

/** Sections the person opened or closed before on this kind of request (store/folds.ts). */
export type Folds = ReadonlyMap<string, boolean>;

/**
 * The page's top-level folds share one `name`, so the browser keeps at most
 * one of them open (exclusive `<details>`).
 */
export const ONE_OPEN = "ap-one";

/**
 * A collapsible section the page remembers per kind of request. The client
 * script posts a toggle; the server renders the remembered state next time.
 */
export function fold(
  folds: Folds,
  section: string,
  openByDefault: boolean,
  summary: Html,
  content: Html,
  className = "ap-fold",
  exclusive = false,
): Html {
  const open = folds.get(section) ?? openByDefault;
  return html`<details class="${className}"${exclusive ? html` name="${ONE_OPEN}"` : ""} data-heel-fold="${section}"${flag("open", open)}>
    <summary><span class="fold-label">${summary}</span>${CHEV}</summary>
    ${content}
  </details>`;
}
