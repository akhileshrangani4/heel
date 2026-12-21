import { accountPage } from "../account-page.ts";
import type { ConnectionRow, ServerDetails } from "../connections.ts";
import { conn, PREVIEW_CALLBACK } from "./connection-stories.ts";
import { NOW } from "./fixtures.ts";
import { SAMPLE_LOGO_LIGHT } from "./sample-logos.ts";
import { form, LONG_ALIAS, pageStory, type Story } from "./story.ts";

/**
 * Every state an account's own page (`/connections/<name>`) can be in, to
 * look over side by side: each kind of account, each sign-in state, sharing
 * and approvers, a member who isn't an admin, the notices, and long values.
 */

type Manage = Parameters<typeof accountPage>[0]["manage"];
type Outcome = Parameters<typeof accountPage>[0]["outcome"];

const ADMIN: Manage = {
  csrfToken: "preview",
  people: ["alice", "bo"],
  admin: true,
  callbackUrl: PREVIEW_CALLBACK,
};

const account = (
  state: string,
  label: string,
  row: ConnectionRow,
  options: { manage?: Manage; outcome?: Outcome } = {},
) =>
  pageStory("connections", state, label, row.alias, "connections", () =>
    accountPage({
      row,
      outcome: options.outcome ?? { kind: "none" },
      signInForm: form("/connections/sign-in"),
      now: NOW,
      manage: options.manage ?? ADMIN,
    }),
  );

type HttpServer = Extract<ServerDetails, { transport: "http" }>;

const oauthServer = (url: string, over: Partial<HttpServer> = {}): HttpServer => ({
  transport: "http",
  url,
  auth: "oauth",
  ...over,
});

export const ACCOUNT_STORIES: readonly Story[] = [
  account(
    "account-mcp",
    "MCP server, signed in, with its email and logo",
    conn("granola", "mcp:granola", {
      signsIn: true,
      icon: SAMPLE_LOGO_LIGHT,
      server: oauthServer("https://mcp.granola.ai/mcp", {
        clientId: "1b2f0c6e-7a4d-4e8b-9f13-5c2d8a7e41b0",
        signedInAs: { email: "avi@example.com", at: new Date("2026-12-18T16:42:00Z") },
      }),
    }),
  ),
  account(
    "account-mcp-first-sign-in",
    "MCP server added, never signed in",
    conn("linear", "mcp:linear", {
      signsIn: true,
      status: "sign_in_needed",
      lastUsedAt: null,
      server: oauthServer("https://mcp.linear.app/mcp"),
    }),
  ),
  account(
    "account-mcp-expired",
    "MCP server whose sign-in expired (the server refused heel's tokens)",
    conn("railway", "mcp:railway", {
      signsIn: true,
      status: "reconnect_required",
      server: oauthServer("https://mcp.railway.com/mcp", {
        signedInAs: { email: "avi@example.com", at: new Date("2026-11-02T10:00:00Z") },
      }),
    }),
  ),
  account(
    "account-mcp-no-registration",
    "MCP server that won't register heel, before the owner adds an app",
    conn("slack-mcp", "mcp:slack-mcp", {
      signsIn: true,
      status: "sign_in_needed",
      lastUsedAt: null,
      signInStuck: "no_client_registration",
      server: oauthServer("https://mcp.slack.com/mcp"),
    }),
  ),
  account(
    "account-own-client",
    "MCP server through the owner's own OAuth app, which the server refused",
    conn("copilot", "mcp:copilot", {
      signsIn: true,
      status: "sign_in_needed",
      signInStuck: "client_refused",
      server: oauthServer("https://api.githubcopilot.com/mcp/", {
        clientId: "Iv23liP3e8Rk2YqZb1xA",
        ownClient: true,
        clientSecretStored: true,
      }),
    }),
  ),
  account(
    "account-own-client-ready",
    "MCP server through the owner's own public app, signed in",
    conn("copilot", "mcp:copilot", {
      signsIn: true,
      server: oauthServer("https://api.githubcopilot.com/mcp/", {
        clientId: "Iv23liP3e8Rk2YqZb1xA",
        ownClient: true,
      }),
    }),
  ),
  account(
    "account-security-check",
    "MCP server whose last sign-in failed a security check",
    conn("railway", "mcp:railway", {
      signsIn: true,
      status: "sign_in_needed",
      signInStuck: "issuer_mismatch",
      server: oauthServer("https://mcp.railway.com/mcp"),
    }),
  ),
  account(
    "account-mcp-key",
    "MCP server that takes a key",
    conn("exa", "mcp:exa", {
      holdsKey: true,
      server: { transport: "http", url: "https://mcp.exa.ai/mcp", auth: "key" },
    }),
  ),
  account(
    "account-mcp-none",
    "MCP server with no sign-in",
    conn("deepwiki", "mcp:deepwiki", {
      server: { transport: "http", url: "https://mcp.deepwiki.com/mcp", auth: "none" },
    }),
  ),
  account(
    "account-mcp-local",
    "Local MCP server heel runs in its sandbox",
    conn("notes", "mcp:notes", {
      server: {
        transport: "stdio",
        command: "/usr/local/bin/notes-mcp",
        args: ["--stdio", "--vault", "/home/avi/notes"],
      },
    }),
  ),
  account("account-gmail", "Gmail, signed in", conn("gmail-work", "gmail", { signsIn: true })),
  account(
    "account-gmail-setup",
    "Gmail before heel has a Google sign-in set up",
    conn("gmail-home", "gmail", {
      signsIn: true,
      status: "sign_in_needed",
      lastUsedAt: null,
      setup: {
        label: "Google",
        configKey: "providers.google",
        docsUrl: "https://useheel.dev/docs/connect#google-sign-in",
      },
    }),
  ),
  account(
    "account-key-ready",
    "Key account (GitHub), ready",
    conn("github", "github", { holdsKey: true }),
  ),
  account(
    "account-key",
    "Key account whose key the service refused",
    conn("stripe", "http", { holdsKey: true, status: "reconnect_required" }),
  ),
  account(
    "account-shared",
    "Shared with a person and a group, with approvers named",
    conn("github", "github", {
      holdsKey: true,
      sharing: {
        sharedWith: [{ user: "alice" }, { group: "Eng, Platform" }],
        approvers: [{ user: "bo" }, { user: "alice", repo: "acme/prod" }],
      },
    }),
    { manage: { ...ADMIN, groups: true } },
  ),
  account(
    "account-member",
    "Seen by a member who isn't an admin: approvers are read only",
    conn("github", "github", {
      holdsKey: true,
      sharing: { sharedWith: [], approvers: [{ user: "bo" }] },
    }),
    { manage: { ...ADMIN, admin: false } },
  ),
  account(
    "account-alone",
    "On a heel with nobody else: nothing to share with",
    conn("github", "github", { holdsKey: true }),
    { manage: { ...ADMIN, people: [] } },
  ),
  account(
    "account-hide-gap",
    "HTTP account whose hide entries can't reach some responses (I-46)",
    conn("my-api", "http", {
      holdsKey: true,
      unhideable: ["GET /threads", "GET /threads/{id}", "GET /contacts"],
    }),
  ),
  account(
    "account-long",
    "A 64-character name and a long server URL",
    conn(LONG_ALIAS, `mcp:${LONG_ALIAS}`, {
      signsIn: true,
      server: oauthServer(
        "https://mcp.a-rather-long-subdomain.example-enterprise-tenant.com/v2/mcp/streamable-http?region=eu-central-1",
        {
          clientId: "client-0b9f6c1e2d3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c",
          signedInAs: {
            email: "someone.with.a.very.long.name@subsidiary.example-enterprise.com",
            at: new Date("2026-12-18T16:42:00Z"),
          },
        },
      ),
    }),
  ),
  account(
    "account-saved",
    "Just after changing the OAuth app: the notice",
    conn("copilot", "mcp:copilot", {
      signsIn: true,
      status: "reconnect_required",
      server: oauthServer("https://api.githubcopilot.com/mcp/", {
        clientId: "Iv23liP3e8Rk2YqZb1xA",
        ownClient: true,
      }),
    }),
    { outcome: { kind: "client", alias: "copilot", unchecked: false } },
  ),
  account(
    "account-sign-in-failed",
    "Just after a sign-in the server refused: the notice",
    conn("granola", "mcp:granola", {
      signsIn: true,
      status: "sign_in_needed",
      server: oauthServer("https://mcp.granola.ai/mcp"),
    }),
    {
      outcome: {
        kind: "failed",
        alias: "granola",
        message: "The server didn't accept the sign-in.",
      },
    },
  ),
];
