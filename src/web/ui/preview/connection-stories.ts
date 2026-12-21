import { accountPage } from "../account-page.ts";
import { type ConnectionRow, connectionsPage } from "../connections.ts";
import { stuckNotice, WONT_WORK_ON_RETRY } from "../sign-in-failure.ts";
import { connectChoices, NOW } from "./fixtures.ts";
import { SAMPLE_LOGO_DARK, SAMPLE_LOGO_LIGHT } from "./sample-logos.ts";

import { ago, form, LONG_ALIAS, pageStory, type Story } from "./story.ts";

const conn = (
  alias: string,
  provider: string,
  over: Partial<ConnectionRow> = {},
): ConnectionRow => ({
  alias,
  provider,
  status: "active",
  signsIn: false,
  setup: null,
  lastUsedAt: ago(3 * 3_600_000),
  ...over,
});

/** The redirect URI a preview heel's OAuth apps would list. */
const PREVIEW_CALLBACK = "https://heel.example.com/oauth/upstream/callback";

const GRANOLA = conn("granola", "mcp:granola", {
  signsIn: true,
  server: {
    transport: "http",
    url: "https://mcp.granola.ai/mcp",
    auth: "oauth",
    clientId: "1b2f0c6e-7a4d-4e8b-9f13-5c2d8a7e41b0",
    signedInAs: { email: "avi@example.com", at: new Date("2026-12-18T16:42:00Z") },
  },
});

const CONNECTIONS: ConnectionRow[] = [
  conn("gmail-work", "gmail", { signsIn: true }),
  conn("calendar", "google-calendar", { signsIn: true, status: "reconnect_required" }),
  conn("outlook", "outlook-mail", {
    signsIn: true,
    status: "sign_in_needed",
    lastUsedAt: null,
    setup: {
      label: "Microsoft",
      configKey: "providers.microsoft",
      docsUrl: "https://useheel.dev/docs/configuration",
    },
  }),
  conn("github", "github"),
  conn("stripe", "http", { holdsKey: true, status: "reconnect_required" }),
  GRANOLA,
];

const connections = (
  state: string,
  label: string,
  rows: readonly ConnectionRow[],
  outcome: Parameters<typeof connectionsPage>[0]["outcome"] = { kind: "none" },
  connect?: Parameters<typeof connectionsPage>[0]["connect"],
) =>
  pageStory("connections", state, label, "Connections", "connections", () =>
    connectionsPage({
      rows,
      outcome,
      ...(connect !== undefined && { connect }),
      signInForm: form("/connections/sign-in"),
      now: NOW,
      manage: {
        csrfToken: "preview",
        people: ["alice", "bo"],
        admin: true,
        callbackUrl: PREVIEW_CALLBACK,
      },
    }),
  );

const MANAGE = {
  csrfToken: "preview",
  people: ["alice", "bo"],
  admin: true,
  callbackUrl: PREVIEW_CALLBACK,
};

/** One account's own page (`/connections/<name>`). */
const account = (
  state: string,
  label: string,
  row: ConnectionRow,
  outcome: Parameters<typeof accountPage>[0]["outcome"] = { kind: "none" },
) =>
  pageStory("connections", state, label, row.alias, "connections", () =>
    accountPage({
      row,
      outcome,
      signInForm: form("/connections/sign-in"),
      now: NOW,
      manage: MANAGE,
    }),
  );

export const CONNECTION_STORIES: readonly Story[] = [
  account("account-mcp", "An MCP server's own page: signed in, with its email", GRANOLA),
  account(
    "account-own-client",
    "An MCP server signed in through the owner's own OAuth app, which the server refused",
    conn("copilot", "mcp:copilot", {
      signsIn: true,
      status: "sign_in_needed",
      signInStuck: "client_refused",
      server: {
        transport: "http",
        url: "https://api.githubcopilot.com/mcp/",
        auth: "oauth",
        clientId: "Iv23liP3e8Rk2YqZb1xA",
        ownClient: true,
        clientSecretStored: true,
      },
    }),
  ),
  account(
    "account-key",
    "A key account's own page, its key refused",
    conn("stripe", "http", { holdsKey: true, status: "reconnect_required" }),
  ),
  connections("long-alias", "A 64-character alias", [
    conn(LONG_ALIAS, "github"),
    ...CONNECTIONS.slice(0, 2),
  ]),

  connections("mixed", "Ready, sign-in expired, set up first, needs a new key", CONNECTIONS),
  connections(
    "server-logos",
    "MCP servers' own logos, stored by heel; one without keeps its letter",
    [
      conn("granola", "mcp:granola", { icon: SAMPLE_LOGO_LIGHT }),
      conn("railway", "mcp:railway", { icon: SAMPLE_LOGO_DARK }),
      conn("notes", "mcp:notes"),
      conn("github", "github"),
    ],
  ),
  connections("hide-gap", "Hide entries can't reach into some of an HTTP account's responses", [
    conn("my-api", "http", {
      holdsKey: true,
      unhideable: ["GET /threads", "GET /threads/{id}", "GET /contacts", "GET /drafts"],
    }),
    conn("tickets", "http", { holdsKey: true, unhideable: ["GET /tickets/{id}/messages"] }),
    conn("github", "github"),
  ]),
  connections("connected", "Just signed in", CONNECTIONS.slice(0, 1), {
    kind: "connected",
    alias: "gmail-work",
  }),
  connections(
    "sign-in-stuck",
    "A sign-in that failed a security check",
    [
      conn("railway", "mcp", {
        signsIn: true,
        status: "sign_in_needed",
        signInStuck: "IssuerMismatchError",
      }),
    ],
    { kind: "failed", alias: "railway", message: WONT_WORK_ON_RETRY },
  ),
  connections(
    "needs-own-client",
    "A server that signs in only apps registered ahead of time: bring your own OAuth app",
    [
      conn("github-mcp", "mcp:github-mcp", {
        signsIn: true,
        status: "sign_in_needed",
        signInStuck: "no_client_registration",
      }),
    ],
    {
      kind: "failed",
      alias: "github-mcp",
      message: stuckNotice("no_client_registration", PREVIEW_CALLBACK),
    },
  ),
  connections(
    "own-client-refused",
    "Signed in with the owner's own OAuth app, which the server refused",
    [
      conn("copilot", "mcp:copilot", {
        signsIn: true,
        status: "sign_in_needed",
        signInStuck: "client_refused",
        server: {
          transport: "http",
          url: "https://api.githubcopilot.com/mcp/",
          auth: "oauth",
          clientId: "Iv23liP3e8Rk2YqZb1xA",
          ownClient: true,
        },
      }),
    ],
    {
      kind: "failed",
      alias: "copilot",
      message: stuckNotice("client_refused", PREVIEW_CALLBACK),
    },
  ),
  connections("empty", "Nothing connected yet", []),
  connections(
    "connect-open",
    "Add a connection, step 1: pick a service",
    CONNECTIONS,
    { kind: "none" },
    { open: true },
  ),
  connections(
    "connect-picked",
    "Step 2 for a key service (GitHub): name, key, Connect pinned (open it short for the keyboard case)",
    CONNECTIONS,
    { kind: "none" },
    { open: true, picked: "github" },
  ),
  connections(
    "connect-mcp",
    "Step 2 for an MCP server: name and URL; heel asks the server how it signs in",
    CONNECTIONS,
    { kind: "none" },
    { open: true, picked: "mcp" },
  ),
  connections(
    "connect-20",
    "Step 1 with 20 services (12 made up): a list that scrolls under search",
    CONNECTIONS,
    { kind: "none" },
    { open: true, choices: connectChoices(20) },
  ),
  connections(
    "connect-40",
    "Step 1 with 40 services (32 made up)",
    CONNECTIONS,
    { kind: "none" },
    { open: true, choices: connectChoices(40) },
  ),
  connections(
    "connect-40-search",
    '40 services, "mail" typed: Gmail, Outlook, Mailchimp',
    CONNECTIONS,
    { kind: "none" },
    { open: true, choices: connectChoices(40), query: "mail" },
  ),
  connections(
    "connect-no-match",
    "Nothing matches: one line pointing to MCP server",
    CONNECTIONS,
    { kind: "none" },
    { open: true, choices: connectChoices(40), query: "quokka" },
  ),
  connections(
    "connect-cli",
    "Step 2 for Any CLI: the command to run on heel's host",
    CONNECTIONS,
    { kind: "none" },
    { open: true, picked: "cli" },
  ),
  connections(
    "connect-signin",
    "Step 2 for a sign-in service (Gmail): name only, you sign in after",
    CONNECTIONS,
    { kind: "none" },
    { open: true, picked: "gmail" },
  ),
];
