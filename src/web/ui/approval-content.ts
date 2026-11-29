import { type Folds, fold } from "./approval-fold.ts";
import { ICONS } from "./approval-icons.ts";
import type { ApprovalRequestView } from "./approval-request.ts";
import { type ArgumentLine, argumentLines } from "./argument-lines.ts";
import { formatArguments, formatBytes, plural } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { groupByDomain, homeDomain } from "./mail-domains.ts";
import type { EmailPreview, HttpPreview, MergePreview } from "./summary.ts";

/** Design variant for the email header: like a mail client (A), or one labelled row per field (B). */
export type EmailLayout = "mail" | "rows";

function lineCount(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length;
}

/** Email bodies longer than this show the first lines and fold the rest. */
const BODY_LINES_SHOWN = 6;

/** Recipients by domain: every domain named, outsiders marked, every address on the page. */
function recipients(
  field: string,
  addresses: readonly string[],
  home: string | null,
  folds: Folds,
): Html {
  return html`<ul class="ap-domains">
    ${groupByDomain(addresses, home).map((group) => {
      const outside = group.outside && html` <span class="ap-outside">Outside</span>`;
      if (group.addresses.length <= 3) {
        return html`<li>
          ${group.addresses.map((a) => html`<span class="ap-chip${group.outside && " is-outside"}">${a}</span> `)}${outside}
        </li>`;
      }
      // Only groups of four or more fold, and the domain stays in the summary.
      return html`<li>
        ${fold(
          folds,
          `${field}:${group.domain}`,
          false,
          html`<strong>${group.addresses.length} people</strong> at ${group.domain}${outside}`,
          html`<ul class="ap-addresses">
            ${group.addresses.map((a) => html`<li>${a}</li>`)}
          </ul>`,
        )}
      </li>`;
    })}
  </ul>`;
}

/**
 * The body as readable text. A long one shows its first lines and folds the
 * rest behind "Show all N lines"; every line is on the page either way
 * (I-57), split across two blocks that join back exactly.
 */
function mailBody(body: string, folds: Folds): Html {
  const lines = body.split("\n");
  if (lines.length <= BODY_LINES_SHOWN) {
    return html`<div class="ap-mail"><pre class="body">${body}</pre></div>`;
  }
  const head = lines.slice(0, BODY_LINES_SHOWN).join("\n");
  const rest = lines.slice(BODY_LINES_SHOWN).join("\n");
  return html`<div class="ap-mail">
    <pre class="body">${head}</pre>
    ${fold(
      folds,
      "body",
      false,
      html`Show all ${String(lines.length)} lines`,
      html`<pre class="body">${rest}</pre>`,
      "ap-fold ap-mail-more",
    )}
  </div>`;
}

export const row = (key: string, value: Html | string, className = "ap-row") =>
  html`<div class="${className}"><span class="ap-key">${key}</span><div class="ap-val">${value}</div></div>`;

/**
 * The email as an email: who it goes to, then the subject and body. Empty
 * Cc and Bcc share one line rather than a row each, so nothing is hidden.
 */
export function emailView(
  request: ApprovalRequestView,
  email: EmailPreview,
  folds: Folds,
  layout: EmailLayout,
): Html {
  const id = `email-${request.id}`;
  const home = homeDomain(email.from);
  const empty = emptyCopies(email);
  const attachments = attachmentList(email.attachments);
  const forwarded = forwardedView(email.forwarded, folds);
  return html`<section class="ap-content ap-email" data-layout="${layout}" aria-labelledby="${id}">
    <h2 id="${id}" class="ap-content-title">${emailTitle(request)}</h2>
    ${row("To", toValue(email, home, folds))}
    ${email.cc.length !== 0 && row("Cc", recipients("cc", email.cc, home, folds))}
    ${email.bcc.length !== 0 && row("Bcc", recipients("bcc", email.bcc, home, folds))}
    ${row("From", email.from)}
    ${empty.length !== 0 && html`<p class="ap-none">No ${empty.join(" or ")}</p>`}
    ${row("Subject", html`<strong>${email.subject}</strong>`, "ap-row ap-subject")}
    ${email.bodyFormat === "html" && html`<p class="muted ap-note">HTML source, not rendered</p>`}
    ${mailBody(email.body, folds)}
    ${forwarded} ${attachments}
  </section>`;
}

function emailTitle(request: ApprovalRequestView): string {
  if (request.action === "email.draft") return "Draft, not sent";
  return "Email";
}

function toValue(email: EmailPreview, home: string | null, folds: Folds): Html {
  if (email.to.length === 0) return html`<span class="muted">Nobody</span>`;
  return recipients("to", email.to, home, folds);
}

/** Cc and Bcc left empty, named together on one line. */
function emptyCopies(email: EmailPreview): string[] {
  const empty: string[] = [];
  if (email.cc.length === 0) empty.push("cc");
  if (email.bcc.length === 0) empty.push("bcc");
  return empty;
}

function attachmentList(attachments: EmailPreview["attachments"]): Html | "" {
  if (attachments.length === 0) return "";
  return html`<ul class="ap-files" aria-label="Attachments, not opened by heel">
          ${attachments.map(
            (a) => html`<li class="ap-file">
              <span class="ap-file-icon">${trusted(ICONS.paperclip)}</span>
              <span class="ap-file-name">${a.name}</span>
              <span class="muted">${formatBytes(a.size)}</span>
            </li>`,
          )}
        </ul>`;
}

function forwardedView(forwarded: EmailPreview["forwarded"], folds: Folds): Html | "" {
  if (forwarded === undefined) return "";
  return html`<div class="ap-forwarded">
          ${fold(
            folds,
            "forwarded",
            true,
            html`Forwards ${plural(lineCount(forwarded.text), "line")}`,
            html`<pre class="body">${forwarded.text}</pre>`,
          )}
          ${
            forwarded.attachments.length !== 0 &&
            html`<p class="muted">
                  With ${forwarded.attachments.join(", ")}, not opened by heel
                </p>`
          }
        </div>`;
}

export function mergeView(request: ApprovalRequestView, merge: MergePreview): Html {
  const id = `merge-${request.id}`;
  return html`<section class="ap-content" aria-labelledby="${id}">
    <h2 id="${id}" class="ap-content-title">Merge</h2>
    ${row("Repo", merge.repo)}
    ${row("Pull request", `#${merge.number}`)}
    ${merge.base !== null && row("Into", merge.base)}
    ${merge.method !== null && row("Method", merge.method)}
    ${merge.sha !== null && row("Commit", html`<span class="mono ap-sha">${merge.sha}</span>`)}
  </section>`;
}

/** An HTTP proxy request, with its body decoded: what the API will receive. */
export function httpView(request: ApprovalRequestView, http: HttpPreview): Html {
  const id = `http-${request.id}`;
  const query = Object.entries(http.query);
  const body = httpBody(http.body);
  return html`<section class="ap-content" aria-labelledby="${id}">
    <h2 id="${id}" class="ap-content-title">Request</h2>
    ${row("Call", html`<span class="mono">${http.method} ${http.path}</span>`)}
    ${query.map(([name, value]) =>
      row(`?${name}`, html`<span class="mono">${queryValue(value)}</span>`),
    )}
    ${row("Body", body)}
  </section>`;
}

/** The body as the API receives it: none, a size for bytes, or the text whole. */
function httpBody(body: HttpPreview["body"]): Html {
  if (body.kind === "none") return html`<span class="muted">None</span>`;
  if (body.kind === "bytes") {
    return html`<span class="muted"
            >${formatBytes(body.size)} of ${body.contentType}, not text, so not shown</span
          >`;
  }
  return html`${
    body.kind === "text" && html`<p class="muted ap-note">Sent as ${body.contentType}</p>`
  }<pre class="body">${body.text}</pre>`;
}

function queryValue(value: string | string[]): string {
  if (Array.isArray(value)) return value.join(", ");
  return value;
}

function argumentValue(line: ArgumentLine): Html {
  if (line.block) return html`<pre class="body ap-val">${line.value}</pre>`;
  return html`<span class="ap-val">${line.value}</span>`;
}

/**
 * Every top-level argument, for tools without their own view: who or what
 * it reaches first, then its content, then the rest. Empty ones share a line.
 */
export function argumentsView(request: ApprovalRequestView): Html {
  const id = `what-${request.id}`;
  const lines = argumentLines(request.args);
  const filled = lines.filter((l) => l.empty !== true);
  const empty = lines.filter((l) => l.empty === true).map((l) => l.name);
  return html`<section class="ap-content ap-args-view" aria-labelledby="${id}">
    <h2 id="${id}" class="ap-content-title">What will run</h2>
    ${filled.map(
      (line) =>
        html`<div class="ap-row">
          <span class="ap-key">${line.name}</span>
          ${argumentValue(line)}
        </div>`,
    )}
    ${empty.length !== 0 && html`<p class="ap-none">Left empty: ${empty.join(", ")}</p>`}
  </section>`;
}

/** The exact arguments, as JSON, in the main flow under the content (I-57). */
export function rawArguments(request: ApprovalRequestView, folds: Folds): Html {
  return fold(
    folds,
    "args",
    false,
    html`<span id="args-${request.id}">See raw arguments</span>`,
    html`<pre class="args" tabindex="0" aria-labelledby="args-${request.id}">${formatArguments(
      request.args,
    )}</pre>`,
    "ap-fold ap-args",
    true,
  );
}
