import type { FetchLike } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { accounts } from "../../src/store/schema/org.ts";
import { type Browser, type HumanPlaneHarness, humanPlaneHarness } from "../helpers/human-plane.ts";
import { oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";

/**
 * Adding a remote MCP server from the web app: heel asks the server how it
 * signs in before the passkey, so nobody picks OAuth or not, and the passkey
 * signs what heel will do. A server that takes a key, or one heel couldn't
 * reach, is refused before the passkey with nothing connected.
 */

const PLAIN_URL = "https://plain.example.com/mcp";
const KEY_URL = "https://keyed.example.com/mcp";

/** One fetch for every server these tests add: OAuth, no sign-in, a key, and one that's down. */
function servers(): { fetch: FetchLike; hosts: string[] } {
  const upstream = oauthUpstream();
  const hosts: string[] = [];
  const fetch: FetchLike = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    hosts.push(url.host);
    if (url.host === "plain.example.com" && url.pathname === "/mcp") {
      return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
    }
    if (url.host === "keyed.example.com" && url.pathname === "/mcp") {
      return new Response(null, { status: 401 });
    }
    if (url.host === "down.example.com") throw new TypeError("fetch failed");
    if (url.host.endsWith("upstream.test")) return upstream.fetch(request);
    return new Response("not found", { status: 404 });
  };
  return { fetch, hosts };
}

function setUp(resolveHost?: (host: string) => Promise<readonly string[]>) {
  const fake = servers();
  const h = humanPlaneHarness({
    upstreamOAuth: { fetch: fake.fetch },
    ...(resolveHost !== undefined && { resolveHost }),
  });
  return { h, hosts: fake.hosts };
}

function connect(h: HumanPlaneHarness, as: Browser, body: Record<string, string>) {
  return h.ceremony(
    as,
    { url: "/connections/manage/challenge", body: { op: "connect", service: "mcp", ...body } },
    "/connections/manage/confirm",
  );
}

function account(h: HumanPlaneHarness, alias: string) {
  return h.t.db
    .select()
    .from(accounts)
    .all()
    .find((a) => a.alias === alias);
}

describe("adding a remote MCP server from the web app", () => {
  it("connects a server that signs in with OAuth as oauth, with nobody saying so", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    const done = await connect(h, owner, { alias: "linear", url: UPSTREAM_MCP_URL });
    expect(done.status).toBe(200);
    expect(account(h, "linear")).toMatchObject({
      provider: "mcp:linear",
      status: "sign_in_needed",
    });
    expect(account(h, "linear")?.settings).toMatchObject({ oauth: true });
  });

  it("connects a server with no sign-in as it is, ignoring an oauth field in the form", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    const done = await connect(h, owner, { alias: "plain", url: PLAIN_URL, oauth: "yes" });
    expect(done.status).toBe(200);
    expect(account(h, "plain")).toMatchObject({ provider: "mcp:plain", status: "active" });
    expect(account(h, "plain")?.settings["oauth"]).not.toBe(true);
  });

  it("refuses a server that takes a key before the passkey, with the command to use", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    const refused = await connect(h, owner, { alias: "keyed", url: KEY_URL });
    expect(refused.status).toBe(400);
    const { message } = (await refused.json()) as { message: string };
    expect(message).toContain("takes a key or token");
    expect(message).toContain(`heel connect mcp --as keyed --url ${KEY_URL} --credential-stdin`);
    expect(account(h, "keyed")).toBeUndefined();
  });

  it("refuses a server heel couldn't reach, never connecting it as no sign-in", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    const url = "https://down.example.com/mcp";
    const refused = await connect(h, owner, { alias: "down", url });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { message: string }).message).toBe(
      `heel couldn't reach ${url} to see how it signs in. Check the URL and try again.`,
    );
    expect(account(h, "down")).toBeUndefined();
  });

  it("asks only public hosts: a name that points inside is refused without contacting it", async () => {
    const { h, hosts } = setUp(async () => ["10.0.0.7"]);
    const owner = await h.signIn(await h.enroll());
    const refused = await connect(h, owner, { alias: "inside", url: PLAIN_URL });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { message: string }).message).toContain("private address");
    expect(hosts).toEqual([]);
    expect(account(h, "inside")).toBeUndefined();
  });
});
