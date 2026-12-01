import {
  KEY_HELP,
  type KeyService,
  needsKey,
  REQUESTABLE_SERVICES,
  serviceLabel,
} from "../../requests/connection.ts";

/**
 * The services the connect dialog offers. The list comes from the services
 * heel can connect (`REQUESTABLE_SERVICES`, the same list agents may ask
 * for), so a service added there shows up here with no change to the page.
 * A key service's help line and key page come from `KEY_HELP`, the same text
 * `heel_request_connection` gives agents. The extras below only add a default
 * name and words to find a row by; a service without any still appears, named
 * by `serviceLabel`. heel's definitions carry no category, so there are no group
 * headers beyond Other.
 */

export interface ServiceChoice {
  /** The `service` the connect ceremony sends. */
  value: string;
  name: string;
  /** What step 2 asks for: a key, a sign-in after, a server URL, or a command on heel's host. */
  need: "key" | "signin" | "mcp" | "cli";
  /** The name it gets unless you change it. */
  alias: string;
  /** One short line under the key field. */
  help?: string;
  /** Where to get the key; only pages we're sure of. */
  keyPage?: string;
  /** Other words to find it by ("mail" finds Gmail). */
  terms?: string;
}

interface Extras {
  alias?: string;
  terms?: string;
}

const EXTRAS: Readonly<Record<string, Extras>> = {
  github: { terms: "code git repo pull request issues" },
  gmail: { terms: "mail email google inbox" },
  "google-calendar": { alias: "calendar", terms: "calendar events meetings google" },
  outlook: { terms: "mail email microsoft calendar office" },
  slack: { terms: "chat messages" },
  linear: { terms: "issues tickets projects" },
  notion: { terms: "docs notes wiki pages" },
  stripe: { terms: "payments billing invoices" },
};

/** The generic options, always last, under Other. */
export const OTHER_CHOICES: readonly ServiceChoice[] = [
  { value: "mcp", name: "MCP server", need: "mcp", alias: "", terms: "remote server url any" },
  {
    value: "cli",
    name: "Any CLI (heel run)",
    need: "cli",
    alias: "",
    terms: "command terminal run gh",
  },
];

/** A key service's help line and key page; nothing for a service that signs in. */
function keyExtras(service: string): { help?: string; keyPage?: string } {
  if (!needsKey(service)) return {};
  const help = KEY_HELP[service as KeyService];
  if (help.login === undefined) return { help: help.key, keyPage: help.url };
  // GitHub: the gh login first, a fine-grained key for finer control (#390).
  const key = help.key.charAt(0).toLowerCase() + help.key.slice(1);
  return {
    help: `Paste what gh auth token prints, or for finer control at GitHub, ${key}`,
    keyPage: help.url,
  };
}

/** A service that takes an API key asks for one; every other one signs in. */
function howToConnect(service: string): "key" | "signin" {
  if (needsKey(service)) return "key";
  return "signin";
}

/** The built-in services, in one stable alphabetical order. */
export function serviceChoices(): ServiceChoice[] {
  return REQUESTABLE_SERVICES.map((value): ServiceChoice => {
    const extra = EXTRAS[value] ?? {};
    return {
      value,
      name: serviceLabel({ provider: value, alias: value }),
      need: howToConnect(value),
      alias: extra.alias ?? value,
      ...keyExtras(value),
      ...(extra.terms !== undefined && { terms: extra.terms }),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Past this many services the tiles become a one-column list: 8 tiles are
 * four rows of two on a phone, which fit under the search field with Other
 * still on screen at 390x844; a fifth row pushes Other below the fold.
 */
export const LIST_AFTER = 8;
