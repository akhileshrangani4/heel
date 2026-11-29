import { describe, expect, it } from "vitest";
import { MAX_UNUSED_CLIENTS, registerClient } from "../../src/oauth/clients.ts";
import { oauthClients } from "../../src/store/schema/sign-in.ts";
import { testStore } from "../helpers/store.ts";

/**
 * With heel on the public internet (a Cloudflare tunnel, 2.7), anyone can
 * register an OAuth client. Unused ones are capped and cleared after a day.
 */
describe("registering OAuth clients", () => {
  it("caps clients nobody has used, and clears them after a day", () => {
    const t = testStore();
    const now = new Date("2026-11-22T12:00:00Z");
    const register = (at: Date) =>
      registerClient(t.db, {
        orgId: t.orgId,
        name: "scanner",
        redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
        now: at,
      });
    for (let i = 0; i < MAX_UNUSED_CLIENTS; i++) expect(register(now).ok).toBe(true);
    expect(register(now)).toMatchObject({ ok: false, code: "temporarily_unavailable" });
    // A day later the unused ones are gone, and registering works again.
    const later = new Date(now.getTime() + 25 * 60 * 60 * 1000);
    expect(register(later).ok).toBe(true);
    expect(t.db.select().from(oauthClients).all()).toHaveLength(1);
  });
});
