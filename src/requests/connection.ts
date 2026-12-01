import { z } from "zod";
import { publicHostProblem, publicUrlProblem } from "../definitions/mcp/public-only.ts";
import { type ConnectionRequestDetails, expireRequests } from "../store/agent-requests.ts";
import { type AddedRequest, addRequest } from "../store/agent-requests-add.ts";
import type { HeelDb } from "../store/db.ts";
import { newId } from "../store/ids.ts";

/**
 * Connection requests: an agent asks its owner to connect an
 * account, and the owner does it, with a passkey, on heel's page.
 *
 * - The agent can ask only for what needs no secret from it: a built-in
 *   service people sign in to (Gmail, Google Calendar, Outlook), or a remote
 *   MCP server by its https URL. Nothing that runs a program, takes an
 *   OpenAPI file or names where a credential goes.
 * - Asking creates nothing and contacts nothing. No account row exists and
 *   the agent's URL isn't fetched until the owner approves.
 * - The account is always the agent's owner's. What the owner has already
 *   connected never goes back to the agent: a name that's taken is decided
 *   on the owner's page, not in the agent's answer.
 *
 * Rows are never changed once decided, so they are the history too.
 */

/** How long a request waits for its owner. */
export const REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Requests one agent can have waiting at once; each one notifies its owner. */
export const MAX_PENDING_PER_AGENT = 5;
/** Requests one agent can make in an hour, replaced ones included, so it can't flood its owner. */
export const MAX_PER_HOUR = 10;
/** How much of the agent's why is kept: one line. */
export const MAX_WHY_CHARS = 200;

/** Built-in services people sign in to on heel's page. */
export const SIGN_IN_SERVICES = ["gmail", "google-calendar", "outlook"] as const;
/** Built-in services that use a key the owner pastes on heel's page. */
export const KEY_SERVICES = ["github", "slack", "linear", "notion", "stripe"] as const;
/** What an agent may ask for: no secret ever passes through the agent. */
export const REQUESTABLE_SERVICES = [...SIGN_IN_SERVICES, ...KEY_SERVICES] as const;

/** Pure: whether a request's account is made with a key the owner pastes. */
export function needsKey(provider: string): boolean {
  return (KEY_SERVICES as readonly string[]).includes(provider);
}

export type KeyService = (typeof KEY_SERVICES)[number];

/**
 * Where the owner makes each service's key, the least it needs for heel's
 * actions, and what a broader key gives away. The Connections dialog, the
 * request page and `heel_request_connection` all read this, so they say the
 * same thing. Fixed text only: never a credential (I-02).
 */
export const KEY_HELP: Readonly<
  Record<
    KeyService,
    { key: string; url: string; permissions: string; tradeoff: string; login?: string }
  >
> = {
  github: {
    // A gh login first (#390): nothing to make, and heel's rules decide every call.
    login:
      "Already logged in to gh? Use its token, what gh auth token prints: nothing to make, and heel's rules decide what agents can do. Logging gh out later doesn't affect heel; revoking GitHub CLI on GitHub does.",
    key: "A fine-grained personal access token",
    url: "https://github.com/settings/personal-access-tokens/new",
    permissions:
      "Only the repositories it needs. Contents, Issues and Pull requests: read and write. Checks and Commit statuses: read. Workflows: write, only if it edits workflow files. Expiration: 30 days.",
    tradeoff:
      "A fine-grained key lets GitHub itself limit which repositories and permissions heel has. Your gh login's token is simpler, and heel's rules still decide every call.",
  },
  slack: {
    key: "A bot token (xoxb-…) from your Slack app",
    url: "https://api.slack.com/apps",
    permissions:
      "Bot token scopes: channels:read, channels:history and chat:write. Add groups:read and groups:history for private channels.",
    tradeoff: "The bot sees only the channels you add it to.",
  },
  linear: {
    key: "A personal API key (lin_api_…)",
    url: "https://linear.app/settings/account/security",
    permissions: "Read and Write, on only the teams it needs.",
    tradeoff: "A full-access key can do everything you can in Linear.",
  },
  notion: {
    key: "An internal connection's API token",
    url: "https://app.notion.com/developers/connections",
    permissions:
      "Read content, Update content and Insert content. No user information. Then give it only the pages it needs.",
    tradeoff: "It sees only the pages you give it, and their child pages.",
  },
  stripe: {
    key: "A restricted key (rk_…)",
    url: "https://dashboard.stripe.com/apikeys",
    permissions:
      "Write: Payment Intents, Customers, Refunds and Subscriptions. Read: Charges and Payment Methods. Everything else: None.",
    tradeoff: "A secret key (sk_…) works too, but it can do everything in your account.",
  },
};

export interface KeyHelp {
  /** GitHub only: the owner's gh login, offered first. */
  login?: { command: string; note: string };
  url: string;
  permissions: string;
  command: string;
  tradeoff: string;
}

/** The key help an agent passes to its owner: the key table plus the command to hand it over. */
export function keyHelp(service: string, alias: string): KeyHelp | null {
  if (!needsKey(service)) return null;
  const help = KEY_HELP[service as KeyService];
  // Only the service name from heel's list and an alias the schema has checked.
  const command = `heel connect ${service} --as ${alias} --credential-stdin`;
  return {
    ...(help.login !== undefined && {
      login: { command: `gh auth token | ${command}`, note: help.login },
    }),
    url: help.url,
    permissions: help.permissions,
    command,
    tradeoff: help.tradeoff,
  };
}

function keyServiceInAlias(service: string, alias: string): string | undefined {
  if (!needsKey(service)) return undefined;
  return REQUESTABLE_SERVICES.find((name) => name !== service && alias.startsWith(name));
}

function mcpUrlProblem(url: string | undefined): string | null {
  if (url === undefined) return "mcp needs the server's url";
  return agentUrlProblem(url);
}

/**
 * Same characters as `heel connect` (a letter first, then lower-case letters,
 * digits or '-'), but at most 32 long: an alias the agent picks shows in
 * headings, chips and push titles. The owner can still choose up to 64.
 */
const ALIAS = /^[a-z][a-z0-9-]{0,31}$/;

/** What `heel_request_connection` takes. */
export const RequestConnectionInput = z
  .strictObject({
    service: z.enum([...REQUESTABLE_SERVICES, "mcp"]),
    alias: z
      .string()
      .regex(ALIAS, "1–32 lower-case letters, digits or '-', starting with a letter"),
    url: z.string().max(2_048).optional(),
    /** For `mcp`: whether the server wants OAuth sign-in. Defaults to yes. */
    oauth: z.boolean().optional(),
    why: z.string().max(2_000).optional(),
  })
  .superRefine((input, ctx) => {
    // An alias naming another service (github "stripe-live") could get the owner to paste
    // the wrong key, which heel would then send to this service.
    const other = keyServiceInAlias(input.service, input.alias);
    if (other !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["alias"],
        message: `an alias for ${input.service} can't start with ${other}`,
      });
    }
    if (input.service === "mcp") {
      const problem = mcpUrlProblem(input.url);
      if (problem !== null) ctx.addIssue({ code: "custom", path: ["url"], message: problem });
    } else if (input.url !== undefined || input.oauth !== undefined) {
      ctx.addIssue({ code: "custom", path: ["url"], message: "url and oauth are only for mcp" });
    }
  });
export type RequestConnectionInput = z.input<typeof RequestConnectionInput>;

/**
 * Pure: an MCP server URL an agent may name: https on a public host name.
 * Stricter than `heel connect`, so an agent can't use heel's place on the
 * network. Approving checks again what the name resolves to.
 */
export const agentUrlProblem = publicUrlProblem;

export { publicHostProblem };

/** One line of the agent's text, with no line breaks or control characters, capped. */
export function oneLine(text: string | undefined, max: number): string | null {
  if (text === undefined) return null;
  // Control characters, line breaks, and the bidi controls that could make the
  // agent's words read as something else on the page.
  const flat = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes.
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ")
    .trim();
  if (flat === "") return null;
  return flat.slice(0, max);
}

function requestDetails(input: z.output<typeof RequestConnectionInput>): ConnectionRequestDetails {
  if (input.service === "mcp") {
    return {
      provider: "mcp",
      alias: input.alias,
      // Stored as heel reads it, so the page shows exactly what heel will contact.
      url: new URL(input.url ?? "").href,
      oauth: input.oauth ?? true,
    };
  }
  return { provider: input.service, alias: input.alias };
}

/**
 * Stores a request for the agent's owner. An earlier waiting request from
 * the same agent for the same name is replaced. Nothing else is looked at,
 * so the answer says nothing about the owner's accounts.
 */
export function requestConnection(
  db: HeelDb,
  who: { orgId: string; ownerId: string; agentId: string },
  input: z.output<typeof RequestConnectionInput>,
  now: Date,
): AddedRequest {
  expireRequests(db, now);
  const details = requestDetails(input);
  return addRequest(
    db,
    {
      id: newId("agentRequest"),
      kind: "connection",
      orgId: who.orgId,
      ownerId: who.ownerId,
      agentId: who.agentId,
      details,
      why: oneLine(input.why, MAX_WHY_CHARS),
      expiresAt: new Date(now.getTime() + REQUEST_TTL_MS),
    },
    { pending: MAX_PENDING_PER_AGENT, perHour: MAX_PER_HOUR },
    now,
  );
}

/** Pure: heel's own name for what is asked for. */
export function serviceLabel(details: ConnectionRequestDetails): string {
  switch (details.provider) {
    case "gmail":
      return "Gmail";
    case "google-calendar":
      return "Google Calendar";
    case "outlook":
      return "Outlook";
    case "github":
      return "GitHub";
    case "slack":
      return "Slack";
    case "linear":
      return "Linear";
    case "notion":
      return "Notion";
    case "stripe":
      return "Stripe";
    case "mcp":
      if (details.url === undefined || !URL.canParse(details.url)) return "an MCP server";
      return `the MCP server at ${new URL(details.url).host}`;
    default:
      return details.provider;
  }
}
