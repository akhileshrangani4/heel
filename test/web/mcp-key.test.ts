import { describe, expect, it } from "vitest";
import { findAccount } from "../../src/store/directory.ts";
import { connected } from "../helpers/connect.ts";
import { type Browser, type HumanPlaneHarness, humanPlaneHarness } from "../helpers/human-plane.ts";

/**
 * An MCP server connected with a key (`--credential-stdin`) has a Key card
 * on its page, like a built-in key service: its owner pastes a new key with
 * a passkey, and heel never shows the old one. One that signs in with OAuth
 * has no key to replace.
 */

function manage(h: HumanPlaneHarness, as: Browser, body: Record<string, string>, key?: string) {
  return h.ceremony(
    as,
    { url: "/connections/manage/challenge", body },
    "/connections/manage/confirm",
    { ...(key !== undefined && { key }) },
  );
}

describe("an MCP server that takes a key", () => {
  it("I-02: replaces its key from its page with a passkey, never showing it", async () => {
    const h = humanPlaneHarness({
      upstreamOAuth: { fetch: async () => new Response(null, { status: 500 }) },
    });
    const base = { orgId: h.t.orgId, ownerId: h.t.ownerId, provider: "mcp" } as const;
    connected(
      h.t.db,
      h.vault,
      {
        ...base,
        alias: "exa",
        url: "https://mcp.exa.ai/mcp",
        credential: { type: "static", value: "exa-old-key-1f3a" },
      },
      new Date(),
    );
    connected(
      h.t.db,
      h.vault,
      { ...base, alias: "linear", url: "https://mcp.linear.app/mcp", oauth: true },
      new Date(),
    );
    const owner = await h.signIn(await h.enroll());

    const page = await (await h.fetch("/connections/exa", { as: owner })).text();
    expect(page).toContain('id="rekey-acct-key"');
    expect(page).not.toContain("exa-old-key-1f3a");

    expect((await manage(h, owner, { op: "rekey", alias: "exa" }, "exa-new-key-9c2d")).status).toBe(
      200,
    );
    const exa = findAccount(h.t.db, h.t.orgId, "exa");
    const stored = h.vault.get(exa?.id ?? "");
    expect(stored.type === "static" && stored.value.reveal()).toBe("exa-new-key-9c2d");

    // An OAuth server has no key: nothing to replace.
    const oauthPage = await (await h.fetch("/connections/linear", { as: owner })).text();
    expect(oauthPage).not.toContain('id="rekey-acct-key"');
    expect((await manage(h, owner, { op: "rekey", alias: "linear" }, "x")).status).toBe(400);
  });
});
