import { describe, expect, it } from "vitest";
import { type ConnectionRow, connectionsPage } from "../../src/web/ui/connections.ts";

/**
 * A signed-in account's row shows no sign-in button: signing in again
 * (another account, renewed access) is in its Manage panel. An MCP
 * server's panel says where the server is and how heel gets in, from what
 * was stored when it was connected.
 */

const manage = { csrfToken: "t", people: [], groups: false, admin: true };
const signInForm = { action: "/connections/sign-in", csrfToken: "t" };

function render(rows: ConnectionRow[]): string {
  return String(connectionsPage({ rows, outcome: { kind: "none" }, signInForm, manage }));
}

/** The row itself, without its Manage panel. */
function rowOf(page: string, alias: string): string {
  const start = page.indexOf(`data-alias="${alias}"`);
  const row = page.slice(start, page.indexOf("</li>", start));
  return row.slice(0, row.indexOf('<details class="conn-manage"'));
}

function panelOf(page: string, alias: string): string {
  const start = page.indexOf(`data-alias="${alias}"`);
  const row = page.slice(start, page.indexOf("</li>", start));
  return row.slice(row.indexOf('<details class="conn-manage"'));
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

describe("signing in again, and an MCP server's details, on Connections", () => {
  it("puts Sign in again in a ready account's Manage panel, not on its row", () => {
    const page = render([granola("active")]);
    expect(rowOf(page, "granola")).not.toContain("Sign in");
    expect(panelOf(page, "granola")).toContain("Sign in again");
  });

  it("keeps Sign in on the row while the account needs it", () => {
    for (const status of ["sign_in_needed", "reconnect_required"] as const) {
      const page = render([granola(status)]);
      expect(rowOf(page, "granola")).toContain(">Sign in</button>");
      expect(panelOf(page, "granola")).not.toContain("Sign in again");
    }
  });

  it("shows a remote server's URL, how heel signs in and the client it registered as", () => {
    const panel = panelOf(render([granola("active")]), "granola");
    expect(panel).toContain("https://mcp.granola.ai/mcp");
    expect(panel).toContain("You sign in to it (OAuth)");
    expect(panel).toContain("client-1");
  });

  it("shows a local server's command", () => {
    const local: ConnectionRow = {
      alias: "notes",
      provider: "mcp:notes",
      status: "active",
      signsIn: false,
      setup: null,
      server: { transport: "stdio", command: "/usr/bin/notes-mcp", args: ["--stdio"] },
    };
    const panel = panelOf(render([local]), "notes");
    expect(panel).toContain("/usr/bin/notes-mcp --stdio");
    expect(panel).not.toContain("Sign in again");
  });
});
