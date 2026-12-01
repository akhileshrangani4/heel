import { describe, expect, it } from "vitest";
import { type ConnectionRow, connectionsPage } from "../../src/web/ui/connections.ts";

/**
 * The Connections page tells a first sign-in apart from one that expired
 * (issue #394): "Needs sign-in" for an account its owner hasn't signed in
 * to yet, "Sign-in expired" for one that needs signing in again.
 */

const row = (alias: string, status: ConnectionRow["status"]): ConnectionRow => ({
  alias,
  provider: "google-calendar",
  status,
  signsIn: true,
  setup: null,
});

describe("a sign-in account's status on Connections", () => {
  it("reads Needs sign-in before the first sign-in and Sign-in expired after one lapses", () => {
    const page = String(
      connectionsPage({
        rows: [row("calendar-new", "sign_in_needed"), row("calendar-old", "reconnect_required")],
        outcome: { kind: "none" },
        signInForm: { action: "/connections/sign-in", csrfToken: "t" },
      }),
    );
    const of = (alias: string) => {
      const start = page.indexOf(`data-alias="${alias}"`);
      return page.slice(start, page.indexOf("</li>", start));
    };
    expect(of("calendar-new")).toContain("Needs sign-in");
    expect(of("calendar-new")).not.toContain("Sign-in expired");
    expect(of("calendar-old")).toContain("Sign-in expired");
  });
});
