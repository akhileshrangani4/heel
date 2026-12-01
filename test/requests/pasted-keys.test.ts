import { describe, expect, it } from "vitest";
import { findRequest } from "../../src/store/agent-requests.ts";
import { attribute } from "../helpers/human-plane.ts";
import { accountNamed, setUp } from "./helpers.ts";

describe("services that use a pasted key (2.5, part 2)", () => {
  const KEY = "ghp_pasted-on-heels-page-only";

  it("asks the owner for the key on the page, and stores it in the vault only", async () => {
    const { h, id } = setUp({ service: "github", alias: "gh-new", why: "to read your PRs" });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain("wants to connect GitHub");
    expect(page).toContain('name="key"');
    expect(page).toContain("gh auth token");
    expect(page).toContain('data-heel-options="request-key"');
    // #390: the gh login comes first; the fine-grained key is for finer control.
    expect(page.indexOf("Already logged in to gh?")).toBeGreaterThan(-1);
    expect(page.indexOf("Already logged in to gh?")).toBeLessThan(
      page.indexOf("For finer control at GitHub: A fine-grained personal access token"),
    );

    const done = await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
      { key: KEY },
    );
    expect(done.status).toBe(200);
    const answer = await done.text();
    expect(answer).not.toContain(KEY);
    const account = accountNamed(h, "gh-new");
    expect(account).toMatchObject({ provider: "github", status: "active" });
    expect(h.vault.get(account?.id ?? "")).toMatchObject({ type: "static" });
    expect(JSON.stringify(findRequest(h.t.db, h.t.orgId, id))).not.toContain(KEY);
    const after = await (await h.fetch(`/requests/${id}?approved`, { as: owner })).text();
    expect(after).toContain("is connected");
    expect(after).not.toContain(KEY);
  });

  it("won't store a key the service rejects; the request keeps waiting for a good one", async () => {
    const asked: string[] = [];
    const { h, id } = setUp({ service: "github", alias: "gh-new" }, async (provider, key) => {
      asked.push(`${provider}:${key}`);
      if (key === KEY) return { status: "ok" };
      return {
        status: "rejected",
        message: "GitHub rejected this key (wrong, expired or revoked)",
      };
    });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    const bad = await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
      { key: "ghp_placeholder" },
    );
    expect(bad.status).toBe(409);
    expect(await bad.text()).toContain("GitHub rejected this key");
    expect(accountNamed(h, "gh-new")).toBeUndefined();
    expect(findRequest(h.t.db, h.t.orgId, id)?.status).toBe("pending");

    const good = await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
      { key: KEY },
    );
    expect(good.status).toBe(200);
    expect(accountNamed(h, "gh-new")).toMatchObject({ status: "active" });
    expect(asked).toEqual(["github:ghp_placeholder", `github:${KEY}`]);
  });

  it("connects a key heel couldn't check, and says so", async () => {
    const { h, id } = setUp({ service: "notion", alias: "notion-new" }, async () => ({
      status: "unchecked",
      message: "heel couldn't check this key",
    }));
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    const done = await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
      { key: KEY },
    );
    expect(done.status).toBe(200);
    const next = ((await done.json()) as { next: string }).next;
    expect(next).toContain("unchecked");
    const after = await (await h.fetch(next, { as: owner })).text();
    expect(after).toContain("heel couldn't check the key.");
  });

  it("won't connect without a key, and the request keeps waiting", async () => {
    const { h, id } = setUp({ service: "stripe", alias: "stripe-new" });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain("rk_");
    const done = await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
    );
    expect(done.status).toBe(400);
    expect(accountNamed(h, "stripe-new")).toBeUndefined();
    expect(findRequest(h.t.db, h.t.orgId, id)?.status).toBe("pending");
  });

  it("a sign-in service takes no key, even if one is sent", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).not.toContain('name="key"');
    await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
      { key: "should-be-ignored" },
    );
    const account = accountNamed(h, "inbox-new");
    expect(account?.status).toBe("reconnect_required");
  });
});
