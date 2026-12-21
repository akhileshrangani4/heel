import { describe, expect, it, onTestFinished, vi } from "vitest";
import { upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { UPSTREAM_CALLBACK_PATH } from "../../src/definitions/mcp/upstream-oauth.ts";
import { findAccount } from "../../src/store/directory.ts";
import { connected } from "../helpers/connect.ts";
import {
  type Browser,
  type HumanPlaneHarness,
  humanPlaneHarness,
  PUBLIC_URL,
} from "../helpers/human-plane.ts";
import { oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";

/**
 * An MCP account's own OAuth app, from its Manage panel: for a server that
 * won't register heel (GitHub's, Slack's), the owner registers an app there
 * and enters it here, with a passkey. Its id is public and goes in the
 * account's settings; its secret travels only with the signed answer and
 * goes only to the vault. Clearing it lets heel register itself again.
 */

const CLIENT_ID = "Iv1.owners-app";
const SECRET = "owners-client-secret-9d2e";
const CALLBACK = new URL(UPSTREAM_CALLBACK_PATH, PUBLIC_URL).toString();

function setUp() {
  // The SDK warns on the console when a server has no registration endpoint.
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  const upstream = oauthUpstream({
    registers: false,
    preRegistered: { clientId: CLIENT_ID, redirectUris: [CALLBACK], secret: SECRET },
  });
  const h = humanPlaneHarness({ upstreamOAuth: { fetch: upstream.fetch } });
  connected(
    h.t.db,
    h.vault,
    {
      orgId: h.t.orgId,
      ownerId: h.t.ownerId,
      provider: "mcp",
      alias: "copilot",
      url: UPSTREAM_MCP_URL,
      oauth: true,
    },
    new Date(),
  );
  const account = () => {
    const found = findAccount(h.t.db, h.t.orgId, "copilot");
    if (found === null) throw new Error("no account");
    return found;
  };
  return { h, upstream, account };
}

function manage(h: HumanPlaneHarness, as: Browser, body: Record<string, string>, key?: string) {
  return h.ceremony(
    as,
    { url: "/connections/manage/challenge", body },
    "/connections/manage/confirm",
    { ...(key !== undefined && { key }) },
  );
}

/** Start on Connections, follow the server's consent redirect, land back on Connections. */
async function signIn({ h, upstream }: ReturnType<typeof setUp>, as: Browser): Promise<string> {
  const started = await h.fetch("/connections/sign-in", {
    as,
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf: as.csrf, alias: "copilot" }).toString(),
  });
  const location = new URL(started.headers.get("location") ?? "", PUBLIC_URL);
  if (location.origin !== "https://auth.upstream.test") return location.toString();
  const consented = await upstream.fetch(location);
  const callback = new URL(consented.headers.get("location") ?? "");
  const landed = await h.fetch(callback.pathname + callback.search, { as });
  return landed.headers.get("location") ?? "";
}

/** The account's row on Connections, its Manage panel included. */
async function rowOf(h: HumanPlaneHarness, as: Browser): Promise<string> {
  const page = await (await h.fetch("/connections", { as })).text();
  const start = page.indexOf('data-alias="copilot"');
  return page.slice(start, page.indexOf("</li>", start));
}

describe("an MCP account's own OAuth app, from its Manage panel", () => {
  it("I-02: sets the app with a passkey; the secret goes only to the vault, and sign-in uses it", async () => {
    const set = setUp();
    const owner = await set.h.signIn(await set.h.enroll());
    // The server has no registration endpoint: without an app, heel can't sign in.
    expect(await signIn(set, owner)).toMatch(/failed=/);

    const panel = await rowOf(set.h, owner);
    expect(panel).toContain("OAuth app");
    expect(panel).toContain(CALLBACK);
    expect(panel).not.toContain("Let heel register itself");

    const saved = await manage(
      set.h,
      owner,
      { op: "client", alias: "copilot", clientId: CLIENT_ID },
      SECRET,
    );
    expect(saved.status).toBe(200);
    expect(upstreamSettings(set.account().settings)).toMatchObject({
      oauthClient: { client_id: CLIENT_ID, source: "owner" },
    });
    expect(JSON.stringify(set.account().settings)).not.toContain(SECRET);
    expect(set.h.vault.clientSecret(set.account().id)?.reveal()).toBe(SECRET);
    expect(await (await set.h.fetch("/connections", { as: owner })).text()).not.toContain(SECRET);

    expect(await signIn(set, owner)).toMatch(/connected=1/);
    expect(set.account().status).toBe("active");
    const after = await rowOf(set.h, owner);
    expect(after).toContain("Your OAuth app");
    expect(after).toContain("Let heel register itself");
  });

  it("asks for a new sign-in when the app changes, and goes back to heel registering itself", async () => {
    const set = setUp();
    const owner = await set.h.signIn(await set.h.enroll());
    await manage(set.h, owner, { op: "client", alias: "copilot", clientId: CLIENT_ID }, SECRET);
    expect(await signIn(set, owner)).toMatch(/connected=1/);

    // Its tokens came from the old app: a new one needs signing in again.
    await manage(set.h, owner, { op: "client", alias: "copilot", clientId: "Iv1.another" });
    expect(set.account().status).toBe("reconnect_required");
    expect(set.h.vault.clientSecret(set.account().id)).toBeNull();

    const cleared = await manage(set.h, owner, { op: "client", alias: "copilot", clientId: "" });
    expect(cleared.status).toBe(200);
    expect(upstreamSettings(set.account().settings)).not.toHaveProperty("oauthClient");
  });

  it("I-02: keeps the stored secret, and the sign-in, when the app is saved unchanged", async () => {
    const set = setUp();
    const owner = await set.h.signIn(await set.h.enroll());
    await manage(set.h, owner, { op: "client", alias: "copilot", clientId: CLIENT_ID }, SECRET);
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    // The form comes back with the id filled in and the secret blank: saving it changes nothing.
    expect(await rowOf(set.h, owner)).toContain("Stored; leave empty to keep it");
    const unchanged = await manage(set.h, owner, {
      op: "client",
      alias: "copilot",
      clientId: CLIENT_ID,
    });
    expect(unchanged.status).toBe(200);
    expect(set.h.vault.clientSecret(set.account().id)?.reveal()).toBe(SECRET);
    expect(set.account().status).toBe("active");
    // A new secret for the same app keeps the sign-in too: the tokens were issued to that app.
    await manage(set.h, owner, { op: "client", alias: "copilot", clientId: CLIENT_ID }, "rotated");
    expect(set.h.vault.clientSecret(set.account().id)?.reveal()).toBe("rotated");
    expect(set.account().status).toBe("active");
  });

  it("drops the stored secret only when asked, making the app a public one", async () => {
    const set = setUp();
    const owner = await set.h.signIn(await set.h.enroll());
    await manage(set.h, owner, { op: "client", alias: "copilot", clientId: CLIENT_ID }, SECRET);
    const dropped = await manage(set.h, owner, {
      op: "client",
      alias: "copilot",
      clientId: CLIENT_ID,
      dropSecret: "yes",
    });
    expect(dropped.status).toBe(200);
    expect(set.h.vault.clientSecret(set.account().id)).toBeNull();
    expect(upstreamSettings(set.account().settings)).toMatchObject({
      oauthClient: { client_id: CLIENT_ID, source: "owner" },
    });
  });

  it("refuses a bad client id, another person's account, and an account that doesn't sign in with OAuth", async () => {
    const set = setUp();
    const owner = await set.h.signIn(await set.h.enroll());
    const spaced = await manage(set.h, owner, {
      op: "client",
      alias: "copilot",
      clientId: "two words",
    });
    expect(spaced.status).toBe(400);

    set.h.addUser("sam", "member");
    const sam = await set.h.signIn(await set.h.enroll("sam"));
    const theirs = await manage(
      set.h,
      sam,
      { op: "client", alias: "copilot", clientId: CLIENT_ID },
      "x",
    );
    expect(theirs.status).toBe(400);
    expect(upstreamSettings(set.account().settings)).not.toHaveProperty("oauthClient");

    connected(
      set.h.t.db,
      set.h.vault,
      {
        orgId: set.h.t.orgId,
        ownerId: set.h.t.ownerId,
        provider: "mcp",
        alias: "plain",
        url: "https://plain.upstream.test/mcp",
        oauth: false,
      },
      new Date(),
    );
    const plain = await manage(set.h, owner, { op: "client", alias: "plain", clientId: CLIENT_ID });
    expect(plain.status).toBe(400);
  });
});
