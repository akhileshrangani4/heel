import { describe, expect, it } from "vitest";
import { accountPage } from "../../src/web/ui/account-page.ts";
import { type ConnectionRow, connectionsPage } from "../../src/web/ui/connections.ts";

/**
 * A signed-in account's row on Connections shows no sign-in button: its own
 * page (Manage) has Sign in again, for another account or renewed access.
 * An MCP server's page says where the server is and how heel gets in, from
 * what was stored when it was connected.
 */

const manage = { csrfToken: "t", people: [], groups: false, admin: true };
const signInForm = { action: "/connections/sign-in", csrfToken: "t" };

/** The account's row on the Connections list. */
function rowOf(rows: ConnectionRow[], alias: string): string {
  const page = String(connectionsPage({ rows, outcome: { kind: "none" }, signInForm, manage }));
  const start = page.indexOf(`data-alias="${alias}"`);
  return page.slice(start, page.indexOf("</li>", start));
}

function pageOf(row: ConnectionRow): string {
  return String(
    accountPage({ row, outcome: { kind: "none" }, signInForm, manage, now: new Date() }),
  );
}

const granola = (status: ConnectionRow["status"]): ConnectionRow => ({
  alias: "granola",
  provider: "mcp:granola",
  status,
  signsIn: true,
  setup: null,
  server: {
    transport: "http",
    url: "https://mcp.granola.ai/mcp",
    auth: "oauth",
    clientId: "client-1",
  },
});

describe("signing in again, and an MCP server's details", () => {
  it("puts Sign in again on a ready account's own page, and a Manage link on its row", () => {
    const row = rowOf([granola("active")], "granola");
    expect(row).not.toContain("Sign in");
    expect(row).toContain('href="/connections/granola"');
    expect(pageOf(granola("active"))).toContain("Sign in again");
  });

  it("shows only the state on the row while the account needs signing in; Sign in is on its page", () => {
    for (const status of ["sign_in_needed", "reconnect_required"] as const) {
      expect(rowOf([granola(status)], "granola")).not.toContain("<button");
      const page = pageOf(granola(status));
      expect(page).toContain(">Sign in</button>");
      expect(page).not.toContain("Sign in again");
    }
  });

  it("shows a remote server's URL, how heel signs in and the client it registered as", () => {
    const page = pageOf(granola("active"));
    expect(page).toContain("https://mcp.granola.ai/mcp");
    expect(page).toContain("OAuth: you sign in on the server");
    expect(page).toContain("client-1");
  });

  it("shows a local server's command", () => {
    const page = pageOf({
      alias: "notes",
      provider: "mcp:notes",
      status: "active",
      signsIn: false,
      setup: null,
      server: { transport: "stdio", command: "/usr/bin/notes-mcp", args: ["--stdio"] },
    });
    expect(page).toContain("/usr/bin/notes-mcp --stdio");
    expect(page).not.toContain("Sign in again");
  });
});
