import { describe, expect, it } from "vitest";
import { KEY_HELP } from "../../src/requests/connection.ts";
import { findRequest } from "../../src/store/agent-requests.ts";
import { connected } from "../helpers/connect.ts";
import { attribute } from "../helpers/human-plane.ts";
import { setUp } from "./helpers.ts";

/** A key request's page shows heel's key help, and closes when the owner connects the name another way (#256). */
describe("a key request on the owner's page", () => {
  it("shows where to make the key and the least it needs, as the agent's answer does", async () => {
    const { h, id } = setUp({ service: "github", alias: "gh-new" });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain(`href="${KEY_HELP.github.url}"`);
    expect(page).toContain(KEY_HELP.github.permissions);
  });

  it("I-56: reads as connected another way once heel connect makes the account, with nothing to approve", async () => {
    const { h, id } = setUp({ service: "github", alias: "gh-new" });
    const owner = await h.signIn(await h.enroll());
    const before = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    connected(
      h.t.db,
      h.vault,
      {
        orgId: h.t.orgId,
        ownerId: h.t.ownerId,
        provider: "github",
        alias: "gh-new",
        credential: { type: "static", value: "ghp_from-the-cli" },
      },
      h.clock.now,
    );
    expect(findRequest(h.t.db, h.t.orgId, id)?.status).toBe("connected");
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toContain("Connected another way");
    expect(page).not.toContain("already has an account named");
    expect(page).not.toContain("data-hash=");
    expect(page).not.toContain('name="key"');
    const challenge = await h.fetch("/requests/challenge", {
      as: owner,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: id, hash: attribute(before, "data-hash") }),
    });
    expect(challenge.status).toBe(404);
  });
});
