import { describe, expect, it } from "vitest";
import { storeAccountIcon } from "../../src/store/account-icons.ts";
import { shareAccount } from "../../src/store/sharing.ts";
import { serviceLogo } from "../../src/web/ui/logos.ts";
import { connected } from "../helpers/connect.ts";
import { humanPlaneHarness } from "../helpers/human-plane.ts";
import { PNG } from "../mcp/icon-fixtures.ts";

/**
 * An MCP account's stored logo on the human plane: served by heel itself,
 * only to people who may use the account, and shown on Connections in place
 * of the letter square.
 */

async function setUp() {
  const refreshed: string[] = [];
  const h = humanPlaneHarness({
    icons: { connected: () => {}, refresh: (account) => refreshed.push(account.alias) },
  });
  const owner = await h.signIn(await h.enroll());
  const at = new Date();
  for (const alias of ["granola", "railway"]) {
    const url = `https://mcp.${alias}.example.com/mcp`;
    const input = { orgId: h.t.orgId, ownerId: h.t.ownerId, provider: "mcp", alias, url };
    const account = connected(h.t.db, h.vault, input, at);
    if (alias === "granola") {
      storeAccountIcon(
        h.t.db,
        account.accountId,
        { bytes: PNG, mime: "image/png", source: "server" },
        at,
      );
    }
  }
  return { h, owner, refreshed };
}

describe("an MCP account's logo", () => {
  it("is served to its owner as heel stored it, with caching headers", async () => {
    const { h, owner } = await setUp();
    const page = await (await h.fetch("/connections", { as: owner })).text();
    const src = /<img src="(\/connections\/granola\/icon\?v=[0-9a-f]{16})"/.exec(page)?.[1];
    expect(src).toBeDefined();
    const icon = await h.fetch(src ?? "", { as: owner });
    expect(icon.status).toBe(200);
    expect(Buffer.from(await icon.arrayBuffer())).toEqual(Buffer.from(PNG));
    expect(icon.headers.get("content-type")).toBe("image/png");
    expect(icon.headers.get("x-content-type-options")).toBe("nosniff");
    expect(icon.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(icon.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    const etag = icon.headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);

    const again = await h.fetch(src ?? "", { as: owner, headers: { "if-none-match": etag } });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  it("shows the letter square for an account with no logo, and looks for logos in the background", async () => {
    const { h, owner, refreshed } = await setUp();
    const page = await (await h.fetch("/connections", { as: owner })).text();
    expect(page).toMatch(
      /<span class="svc-logo svc-image"[^>]*\n?\s*><img src="\/connections\/granola\/icon/,
    );
    expect(page).toMatch(/svc-letter" data-provider="mcp:railway" aria-hidden="true">R</);
    expect(page).toContain('alt=""');
    // The page never names another site's image.
    expect(page).not.toMatch(/<img src="https?:/);
    expect(refreshed.sort()).toEqual(["granola", "railway"]);
    expect((await h.fetch("/connections/railway/icon", { as: owner })).status).toBe(404);
  });

  it("keeps a built-in service's own mark even when given an image", () => {
    const logo = String(serviceLogo("github", "github", "/connections/github/icon?v=0"));
    expect(logo).toContain('data-mark="github"');
    expect(logo).not.toContain("<img");
    expect(String(serviceLogo("mcp:granola", "granola", "/x"))).toContain('<img src="/x" alt=""');
  });

  it("needs a session, and access to the account", async () => {
    const { h } = await setUp();
    const signedOut = await h.fetch("/connections/granola/icon");
    expect(signedOut.status).toBe(303);
    expect(signedOut.headers.get("location")).toMatch(/^\/sign-in/);

    h.addUser("sam", "member");
    const sam = await h.signIn(await h.enroll("sam"));
    // Someone it isn't shared with gets the same answer as for an account that doesn't exist.
    expect((await h.fetch("/connections/granola/icon", { as: sam })).status).toBe(404);
    expect((await h.fetch("/connections/nothing/icon", { as: sam })).status).toBe(404);

    shareAccount(h.t.db, h.t.orgId, "granola", { kind: "user", name: "sam" }, new Date());
    const shared = await h.fetch("/connections/granola/icon", { as: sam });
    expect(shared.status).toBe(200);
    expect(shared.headers.get("content-type")).toBe("image/png");
  });
});
