import type { RenameEffect } from "../../core/rules/agent-rules.ts";
import { dialog, dialogTrigger } from "./dialog.ts";
import { plural } from "./format.ts";
import { type Html, html } from "./html.ts";
import { notice } from "./layout.ts";
import { btn } from "./shadcn/button.ts";

/**
 * Renaming an agent from its menu on the Agents page. No passkey: the agent
 * keeps its id, tokens and history. Rules match agents by name, so the
 * dialog says which rules stop applying, and a name that rules already use
 * gets one more look before it's taken.
 */

/** "1 rule names x" or "2 rules name x". */
function rulesName(n: number, name: string): string {
  if (n === 1) return `1 rule names ${name}`;
  return `${plural(n, "rule")} name ${name}`;
}

/** Pure: one short line on the rules a rename moves the agent out of and into; "" for none. */
export function renameWarning(effect: RenameEffect, from: string, to: string): string {
  const parts: string[] = [];
  if (effect.stop > 0) parts.push(`${rulesName(effect.stop, from)} and will stop applying.`);
  if (effect.start > 0) parts.push(`${rulesName(effect.start, to)} and will start applying.`);
  return parts.join(" ");
}

function renameAction(name: string): string {
  return `/agents/${encodeURIComponent(name)}/rename`;
}

/** The Rename button in an agent's menu, and its dialog. `naming` counts the rules that name it now. */
export function renameAgentDialog(props: {
  name: string;
  key: string;
  csrfToken: string;
  naming: number;
}): Html {
  const id = `rename-${props.key}`;
  const line = renameWarning({ stop: props.naming, start: 0 }, props.name, "");
  return html`${dialogTrigger({ dialogId: `${id}-dialog`, label: "Rename", className: btn("outline") })}
    ${dialog({
      id: `${id}-dialog`,
      title: `Rename ${props.name}`,
      description: "It keeps its token, grants and history. The old name stays taken.",
      body: html`<form method="post" action="${renameAction(props.name)}" class="stack-form dialog-form">
        <input type="hidden" name="csrf" value="${props.csrfToken}" />
        <div class="row">
          <label for="${id}-to">New name</label>
          <input id="${id}-to" name="to" maxlength="64" required value="${props.name}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
        </div>
        ${line !== "" && html`<p class="muted">${line}</p>`}
        <button type="submit" class="${btn()}">Rename</button>
      </form>`,
    })}`;
}

/** The second look, when rules already name the new name. */
export function renameConfirmPage(props: {
  from: string;
  to: string;
  warning: string;
  csrfToken: string;
}): Html {
  return html`<h1>Rename ${props.from} to ${props.to}?</h1>
    ${notice("warn", html`<p>${props.warning}</p>`)}
    <form method="post" action="${renameAction(props.from)}" class="stack-form">
      <input type="hidden" name="csrf" value="${props.csrfToken}" />
      <input type="hidden" name="to" value="${props.to}" />
      <input type="hidden" name="confirmed" value="${props.warning}" />
      <p>
        <button type="submit" class="${btn()}">Rename</button>
        <a class="${btn("outline")}" href="/agents">Cancel</a>
      </p>
    </form>`;
}

/** Why a rename was refused (a taken or malformed name), with the way back. */
export function renameRefusedPage(from: string, message: string): Html {
  const sentence = `${message.charAt(0).toUpperCase()}${message.slice(1)}.`;
  return html`<h1>${from} wasn't renamed</h1>
    ${notice("error", html`<p>${sentence}</p>`)}
    <p><a class="${btn("outline")}" href="/agents">Back to Agents</a></p>`;
}
