import type { FetchLike } from "@modelcontextprotocol/client";
import { describe, expect, it, onTestFinished } from "vitest";
import { ICON_MAX_AGE_MS, IconRefresher } from "../../src/definitions/mcp/icon-refresh.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { accountIcon, iconStates } from "../../src/store/account-icons.ts";
import { findAccount } from "../../src/store/directory.ts";
import { deleteAccount } from "../../src/store/remove-account.ts";
import { connected } from "../helpers/connect.ts";
import { type Browser, humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { captureLogger } from "../helpers/log.ts";
import { oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";
import { fakeWeb, PNG, PNG_BASE64, publicDns } from "./icon-fixtures.ts";

/**
 * MCP servers' logos, end to end: the website icon when the account is
 * connected, the server's own `icons` once the pool connects signed in, and
 * the letter square when neither works.
 */

const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16, 0, 0]);
const GIF = new TextEncoder().encode("GIF89a-server-icon");

function setUp(web: Record<string, Uint8Array | string | (() => Response)> = {}) {
  const upstream = oauthUpstream();
  // Icons, the server's own host included, come from this web; MCP and sign-in go to the fake server.
  const site = fakeWeb(web);
  const iconFetch: FetchLike = async (input, init) => {
    const url = new Request(input, init).url;
    if (url in web) return site.fetch(input, init);
    return upstream.fetch(input, init);
  };
  const { logger } = captureLogger();
  let now = new Date("2026-12-20T12:00:00Z");
  const h = humanPlaneHarness({ upstreamOAuth: { fetch: upstream.fetch } });
  const refresher = new IconRefresher({
    db: h.t.db,
    log: logger,
    now: () => now,
    fetch: iconFetch,
    resolveHost: publicDns,
  });
  const account = connected(
    h.t.db,
    h.vault,
    {
      orgId: h.t.orgId,
      ownerId: h.t.ownerId,
      provider: "mcp",
      alias: "linear",
      url: UPSTREAM_MCP_URL,
      oauth: true,
    },
    new Date(),
  );
  const pool = new UpstreamPool({
    vault: h.vault,
    log: logger,
    fetch: upstream.fetch,
    oauth: { db: h.t.db, vault: h.vault, publicUrl: PUBLIC_URL, now: () => h.clock.now },
    onConnected: (a, server) => refresher.serverConnected(a, server?.icons),
  });
  onTestFinished(() => pool.close());
  return {
    h,
    upstream,
    site,
    refresher,
    pool,
    accountId: account.accountId,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

type Setup = ReturnType<typeof setUp>;

async function signIn(set: Setup, as: Browser) {
  const started = await set.h.fetch("/connections/sign-in", {
    as,
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf: as.csrf, alias: "linear" }).toString(),
  });
  const consented = await set.upstream.fetch(started.headers.get("location") ?? "");
  const callback = new URL(consented.headers.get("location") ?? "");
  await set.h.fetch(callback.pathname + callback.search, { as });
}

/** Signs in, then has the pool connect, as an agent's first call does. */
async function connectPool(set: Setup) {
  const account = findAccount(set.h.t.db, set.h.t.orgId, "linear");
  if (account === null) throw new Error("no account");
  await set.pool.listTools(account, AbortSignal.timeout(10_000));
  await set.refresher.settled();
}

const stored = (set: Setup) => accountIcon(set.h.t.db, set.accountId);

describe("MCP servers' own logos", () => {
  it("keeps the website icon when the account is connected", async () => {
    const set = setUp({ "https://upstream.test/favicon.ico": ICO });
    set.refresher.connected(set.accountId);
    await set.refresher.settled();
    expect(stored(set)).toMatchObject({ mime: "image/x-icon" });
    expect(iconStates(set.h.t.db, [set.accountId]).get(set.accountId)?.source).toBe("site");
  });

  it("reads the server's icons after the pool connects: a data: URI", async () => {
    const set = setUp({ "https://upstream.test/favicon.ico": ICO });
    set.upstream.behaviour.serverIcons = [{ src: `data:image/png;base64,${PNG_BASE64}` }];
    await signIn(set, await set.h.signIn(await set.h.enroll()));
    await connectPool(set);
    expect(Buffer.from(stored(set)?.bytes ?? [])).toEqual(Buffer.from(PNG));
    // The server's own icon came first: the website wasn't needed.
    expect(set.site.seen).toEqual([]);
  });

  it("I-02: reads an https icon on the server's own host without heel's token", async () => {
    const set = setUp({ "https://mcp.upstream.test/icon.gif": GIF });
    set.upstream.behaviour.serverIcons = [
      { src: "https://mcp.upstream.test/icon.svg", mimeType: "image/svg+xml" },
      { src: "https://mcp.upstream.test/icon.gif", sizes: ["64x64"] },
    ];
    await signIn(set, await set.h.signIn(await set.h.enroll()));
    await connectPool(set);
    expect(stored(set)).toMatchObject({ mime: "image/gif" });
    expect(set.site.seen).toEqual([
      { url: "https://mcp.upstream.test/icon.gif", authorization: null, cookie: null },
    ]);
    // The pool's own requests to the same host did carry the token.
    expect(set.upstream.requests.some((r) => r.authorization?.startsWith("Bearer "))).toBe(true);
  });

  it("replaces the website icon with the server's, never the other way", async () => {
    const set = setUp({
      "https://upstream.test/favicon.ico": ICO,
      "https://cdn.upstream.test/logo.png": PNG,
    });
    set.refresher.connected(set.accountId);
    await set.refresher.settled();
    set.upstream.behaviour.serverIcons = [{ src: "https://cdn.upstream.test/logo.png" }];
    await signIn(set, await set.h.signIn(await set.h.enroll()));
    await connectPool(set);
    expect(stored(set)).toMatchObject({ mime: "image/png" });

    // A week on, the page asks again: the website's icon doesn't replace the server's.
    set.advance(ICON_MAX_AGE_MS + 1);
    set.refresher.connected(set.accountId);
    await set.refresher.settled();
    expect(stored(set)).toMatchObject({ mime: "image/png" });
  });

  it("keeps a server's icons that arrive while the website look runs, and uses them next", async () => {
    const set = setUp({
      "https://upstream.test/favicon.ico": ICO,
      "https://cdn.upstream.test/logo.png": PNG,
    });
    set.refresher.connected(set.accountId);
    const account = findAccount(set.h.t.db, set.h.t.orgId, "linear");
    if (account === null) throw new Error("no account");
    // The agent's first call connects while the website look is still out.
    set.refresher.serverConnected(account, [{ src: "https://cdn.upstream.test/logo.png" }]);
    await set.refresher.settled();
    expect(stored(set)).toMatchObject({ mime: "image/png" });
    expect(iconStates(set.h.t.db, [set.accountId]).get(set.accountId)?.source).toBe("server");
  });

  it("never looks for a logo for a built-in service", async () => {
    const set = setUp({});
    const github = connected(
      set.h.t.db,
      set.h.vault,
      {
        orgId: set.h.t.orgId,
        ownerId: set.h.t.ownerId,
        provider: "github",
        alias: "gh-icons",
        credential: { type: "static", value: "ghp_x" },
      },
      new Date(),
    );
    set.refresher.connected(github.accountId);
    await set.refresher.settled();
    expect(set.site.seen).toEqual([]);
    expect(iconStates(set.h.t.db, [github.accountId]).size).toBe(0);
  });

  it("falls back to the letter when nothing works, and looks again only a week later", async () => {
    const set = setUp({});
    set.refresher.connected(set.accountId);
    await set.refresher.settled();
    expect(stored(set)).toBeNull();
    const looked = set.site.seen.length + set.upstream.requests.length;

    set.refresher.connected(set.accountId);
    await set.refresher.settled();
    expect(set.site.seen.length + set.upstream.requests.length).toBe(looked);

    set.advance(ICON_MAX_AGE_MS + 1);
    set.refresher.connected(set.accountId);
    await set.refresher.settled();
    expect(set.upstream.requests.length).toBeGreaterThan(looked);
  });

  it("stores nothing for an account removed while heel looked", async () => {
    const set = setUp({ "https://upstream.test/favicon.ico": ICO });
    set.refresher.connected(set.accountId);
    deleteAccount(set.h.t.db, set.h.t.orgId, { id: set.accountId, alias: "linear" }, new Date());
    await set.refresher.settled();
    expect(stored(set)).toBeNull();
  });
});
