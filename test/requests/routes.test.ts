import { describe, expect, it } from "vitest";
import { requestConnection } from "../../src/requests/connection.ts";
import { findRequest } from "../../src/store/agent-requests.ts";
import { revokeAgent } from "../../src/store/agents.ts";
import { ORG_DEFAULT, setMode } from "../../src/store/modes.ts";
import { removeAccount } from "../../src/vault/manage.ts";
import { dom, text } from "../helpers/dom.ts";
import { attribute, humanPlaneHarness } from "../helpers/human-plane.ts";
import { oneRule } from "../helpers/pipeline.ts";
import { accountNamed, READS, setUp } from "./helpers.ts";

/** Connection requests on the human plane (roadmap 2.5): only the agent's owner sees and decides them. */

describe("connection requests on the approval page", () => {
  it("shows the request in heel's words and what the owner's rules would let the agent do", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    const list = await (await h.fetch("/approvals", { as: owner })).text();
    expect(list).toContain("wants to connect <mark>Gmail</mark>");
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain("wants to connect Gmail");
    expect(page).toContain("inbox-new");
    expect(page).toMatch(/its own words; heel didn(&#39;|')t check them/);
    // The owner's read rule names no account, so it covers the new one: say so.
    expect(page).toContain("See what it can do");
    expect(page).toContain("Runs");
  });

  it("connects it with a passkey, from the stored request, and only then", async () => {
    const { h, id, fetched } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(accountNamed(h, "inbox-new")).toBeUndefined();

    const added = await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
    );
    expect(added.status).toBe(200);
    expect(accountNamed(h, "inbox-new")).toMatchObject({
      provider: "gmail",
      ownerId: h.t.ownerId,
      status: "sign_in_needed",
    });
    expect(findRequest(h.t.db, h.t.orgId, id)).toMatchObject({ status: "approved" });
    // Gmail signs in next, on heel's own page: the request page offers it.
    const after = await (await h.fetch(`/requests/${id}?approved`, { as: owner })).text();
    expect(after).toContain("Sign in to Gmail");
    expect(fetched()).toBe(0);
  });

  it("contacts an MCP server the agent named only after approval", async () => {
    const { h, id, fetched } = setUp({
      service: "mcp",
      alias: "tracker-new",
      url: "https://mcp.example.com/mcp",
      why: "to read your tickets",
    });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain("the MCP server at mcp.example.com");
    expect(page).toContain("https://mcp.example.com/mcp");
    await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
    );
    expect(accountNamed(h, "tracker-new")).toMatchObject({
      provider: "mcp:tracker-new",
      // heel contacts it, its redirects and its sign-in only on public hosts.
      settings: { publicOnly: true },
    });
    expect(fetched()).toBe(0);
  });

  it("I-10: distinguishes an unmatched MCP call from an explicit deny in the summary and details", async () => {
    const { h, id } = setUp({
      service: "mcp",
      alias: "tracker",
      url: "https://mcp.example.com/mcp",
    });
    const owner = await h.signIn(await h.enroll());
    const page = async () => dom(await (await h.fetch(`/requests/${id}`, { as: owner })).text());
    const unmatched = await page();
    expect(text(unmatched.querySelector(".cov-summary"))).toBe(
      "Every call is denied. No rule covers it.",
    );
    expect(text(unmatched.querySelector(".cov-rules"))).toContain("No rule matches");

    h.setRules({
      owner: `rules:
  - name: block-tracker
    match: { account: tracker }
    then: deny
`,
    });
    const blocked = await page();
    expect(text(blocked.querySelector(".cov-summary"))).toBe("Every call is denied.");
    expect(text(blocked.querySelector(".cov-rules"))).toContain("block-tracker");
  });

  it("I-71: a connection's Watch notice keeps org rules in force", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    h.setRules({ org: oneRule("{}", "ask") });
    setMode(h.t.db, {
      orgId: h.t.orgId,
      ownerId: ORG_DEFAULT,
      mode: "shadow",
      by: h.t.ownerId,
      at: h.clock.now,
    });
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain("Everything asks you.");
    expect(page).toContain(
      "Watch mode is on. Calls can run when owner rules deny or ask. Org rules still apply.",
    );
  });

  it("won't connect over a name that's taken, and says so to the owner only", async () => {
    // The harness already has a gmail-work account.
    const { h, id } = setUp({ service: "gmail", alias: "gmail-work" });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain("already has an account named gmail-work");
    expect(page).not.toContain("data-hash");
  });

  it("someone else can't see, connect or reject it; rejecting connects nothing", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    h.addUser("sam", "admin");
    const sam = await h.signIn(await h.enroll("sam"));
    expect((await h.fetch(`/requests/${id}`, { as: sam })).status).toBe(404);
    const challenge = await h.fetch("/requests/challenge", {
      as: sam,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: id, hash: "x" }),
    });
    expect(challenge.status).toBe(404);

    const rejected = await h.fetch(`/requests/${id}/reject`, {
      as: owner,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: owner.csrf }).toString(),
    });
    expect(rejected.status).toBe(303);
    expect(findRequest(h.t.db, h.t.orgId, id)?.status).toBe("rejected");
    expect(accountNamed(h, "inbox-new")).toBeUndefined();
  });
});

describe("what an agent can't do with a connection request", () => {
  it("can't name a host that resolves inside the network; heel checks before approving", async () => {
    let fetched = 0;
    const h = humanPlaneHarness({
      owner: READS,
      upstreamOAuth: {
        fetch: async () => {
          fetched++;
          return new Response("{}");
        },
      },
      resolveHost: async () => ["10.0.0.5"],
    });
    const asked = requestConnection(
      h.t.db,
      { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId: h.agent.agentId },
      { service: "mcp", alias: "looks-public", url: "https://mcp.looks-public.example/mcp" },
      h.clock.now,
    );
    if (!asked.ok) throw new Error(asked.message);
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${asked.requestId}`, { as: owner })).text();
    const done = await h.ceremony(
      owner,
      {
        url: "/requests/challenge",
        body: { requestId: asked.requestId, hash: attribute(page, "data-hash") },
      },
      "/requests/confirm",
    );
    expect(done.status).toBe(409);
    expect(await done.text()).toContain("private address");
    expect(accountNamed(h, "looks-public")).toBeUndefined();
    expect(findRequest(h.t.db, h.t.orgId, asked.requestId)?.status).toBe("pending");
    expect(fetched).toBe(0);
  });

  it("an account made from a request can be removed, and the request keeps its history", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
    );
    expect(accountNamed(h, "inbox-new")).toBeDefined();
    expect(removeAccount(h.t.db, h.t.orgId, "inbox-new", h.clock.now).ok).toBe(true);
    expect(accountNamed(h, "inbox-new")).toBeUndefined();
    expect(findRequest(h.t.db, h.t.orgId, id)).toMatchObject({
      status: "approved",
      accountId: null,
    });
  });

  it("a revoked agent's request can't be connected", async () => {
    const { h, id } = setUp();
    revokeAgent(h.t.db, h.t.orgId, h.agent.agentName, h.clock.now);
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain("has been revoked");
    expect(page).not.toContain("data-hash");
  });
});
