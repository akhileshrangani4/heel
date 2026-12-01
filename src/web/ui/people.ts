import type { PersonView } from "../../store/people.ts";
import { ceremonyButton } from "./ceremony.ts";
import { dialog, dialogTrigger } from "./dialog.ts";
import { plural } from "./format.ts";
import { type Html, html, trusted } from "./html.ts";
import { ELLIPSIS } from "./icons.ts";
import { badge, notice, scrollRegion, type Tone, time } from "./layout.ts";
import { btn } from "./shadcn/button.ts";

/**
 * The People page: who uses this heel, a passkey link for each,
 * and where their notifications go. Admins see everyone; others see
 * themselves.
 */

export interface PeopleLink {
  name: string;
  url: string;
  expiresAt: string;
  /** A recovery link (they already have a passkey) works only from then. */
  activeFrom: string | null;
}

function emailForm(person: PersonView, key: string): Html {
  return html`<div id="email-${key}" class="stack-form">
    <input type="hidden" name="op" value="email" />
    <input type="hidden" name="name" value="${person.name}" />
    <div class="row">
      <label for="email-${key}-address">Notifications go to</label>
      <input id="email-${key}-address" name="email" type="email" maxlength="320" autocomplete="off" value="${person.email ?? ""}" placeholder="name@example.com" />
    </div>
    ${ceremonyButton({
      callback: { handler: "managePeople" },
      intent: "manage-people",
      label: "Save with your passkey",
      tone: "secondary",
      binding: {},
      optionsFrom: `email-${key}`,
    })}
  </div>`;
}

/**
 * Someone with a passkey, even one from an old address, gets a recovery link,
 * which waits a day (see `anyPasskeyIsRecovery`); anyone else a passkey link.
 */
function linkWords(person: PersonView): { note: string; label: string } {
  if (person.passkeys + person.retiredPasskeys > 0) {
    return {
      note: "They have a passkey already, so this is a recovery link: it works a day from now.",
      label: "Make a recovery link",
    };
  }
  return { note: "Send it to them only; it works for 15 minutes.", label: "Make a passkey link" };
}

function linkButton(person: PersonView, key: string): Html {
  const words = linkWords(person);
  return html`<div id="link-${key}" class="form">
    <input type="hidden" name="op" value="link" />
    <input type="hidden" name="name" value="${person.name}" />
    <p class="muted">${words.note}</p>
    ${ceremonyButton({
      callback: { handler: "managePeople" },
      intent: "manage-people",
      label: words.label,
      tone: "secondary",
      binding: {},
      optionsFrom: `link-${key}`,
    })}
  </div>`;
}

const ROLE_TONE: Record<PersonView["role"], Tone> = { admin: "warn", member: "ok" };

/** Like `heel status`: the passkeys that work here, and how many an address move retired. */
function passkeyWords(person: PersonView): string {
  if (person.retiredPasskeys > 0) {
    return `${plural(person.passkeys, "passkey")} (${person.retiredPasskeys} retired).`;
  }
  if (person.passkeys === 0) return "No passkey yet.";
  return `${plural(person.passkeys, "passkey")}.`;
}

function emailWords(email: string | null): string {
  if (email === null) return "No notification email.";
  return `Notifications: ${email}.`;
}

function personRow(
  person: PersonView,
  props: { viewerId: string; admin: boolean },
  index: number,
): Html {
  const key = `p${String(index)}`;
  const you = person.id === props.viewerId;
  return html`<tr class="person" data-person="${person.name}">
    <th scope="row" class="person-name"><strong class="mono">${person.name}</strong>${you && html` <span class="muted">(you)</span>`}</th>
    <td class="person-role">
      ${badge(person.role, ROLE_TONE[person.role])}
      ${person.disabled && badge("disabled", "error")}
    </td>
    <td class="person-meta muted">${passkeyWords(person)} ${emailWords(person.email)}</td>
    <td class="person-manage">${
      !person.disabled &&
      html`<details class="set-menu">
          <summary class="${btn("ghost", "icon-sm")}" aria-label="Manage ${person.name}" title="Manage ${person.name}">${trusted(ELLIPSIS)}</summary>
          <div class="set-menu-panel">
            <p class="set-menu-title">Manage ${person.name}</p>
            ${props.admin && !you && linkButton(person, key)}
            ${emailForm(person, key)}
          </div>
        </details>`
    }</td>
  </tr>`;
}

export function peoplePage(props: {
  people: readonly PersonView[];
  viewerId: string;
  admin: boolean;
  teamSignIn: boolean;
  saved: boolean;
}): Html {
  const canAdd = props.admin && !props.teamSignIn;
  return html`<div class="set-head">
      <div>
        <h1>People</h1>
      </div>
      ${canAdd && dialogTrigger({ dialogId: "add-person-dialog", label: "+ Add person", className: btn("default", "sm") })}
    </div>
    ${props.saved && notice("ok", html`<p>Saved.</p>`)}
    ${addPerson(canAdd, props.admin)}
    ${scrollRegion(
      "People",
      html`<table class="data person-table">
        <caption class="visually-hidden">People</caption>
        <thead>
          <tr>
            <th scope="col">Person</th>
            <th scope="col">Role</th>
            <th scope="col">Passkeys and notifications</th>
            <th scope="col"><span class="visually-hidden">Manage</span></th>
          </tr>
        </thead>
        <tbody>${props.people.map((p, i) => personRow(p, props, i))}</tbody>
      </table>`,
    )}`;
}

/** Admins add people by name, unless people join through the team's sign-in. */
function addPerson(canAdd: boolean, admin: boolean): Html | "" {
  if (canAdd) {
    return dialog({
      id: "add-person-dialog",
      title: "Add a person",
      description: "Lower-case, like a username.",
      body: html`<div id="add-person" class="stack-form">
              <input type="hidden" name="op" value="add" />
              <div class="row">
                <label for="add-person-name">Name</label>
                <input id="add-person-name" name="name" maxlength="64" autocomplete="off" placeholder="sam" autocapitalize="off" autocorrect="off" spellcheck="false" />
              </div>
              ${ceremonyButton({
                callback: { handler: "managePeople" },
                intent: "manage-people",
                label: "Add with your passkey",
                tone: "primary",
                binding: {},
                optionsFrom: "add-person",
              })}
            </div>`,
    });
  }
  if (admin)
    return html`<p class="muted">People join by signing in with your sign-in provider.</p>`;
  return "";
}

/** A passkey link works once, now; a recovery link only from a day later. */
function linkLife(link: PeopleLink): Html {
  if (link.activeFrom === null) {
    return html`It works once, until ${time(new Date(link.expiresAt))}.`;
  }
  return html`A recovery link: it works from ${time(new Date(link.activeFrom))} until ${time(new Date(link.expiresAt))}.`;
}

/** The link, once. */
export function personLinkPage(link: PeopleLink | null): Html {
  if (link === null) {
    return html`<h1>Passkey link</h1>
      ${notice(
        "info",
        html`<p>This link was already shown, or more than 10 minutes have passed. Make another from
          <a href="/people">People</a>.</p>`,
      )}`;
  }
  return html`<h1>${link.name}'s passkey link</h1>
    ${notice(
      "warn",
      html`<p><strong>Copy it now: heel shows it only this once.</strong> Whoever opens it first gets a passkey
        as ${link.name}, so send it to them only.</p>`,
    )}
    <p><label for="person-link">Link</label></p>
    <input id="person-link" class="mono" readonly value="${link.url}" onclick="this.select()" />
    <p class="muted">${linkLife(link)}</p>
    <p><a class="${btn()}" href="/people">Done</a></p>`;
}
