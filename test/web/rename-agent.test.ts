import { describe, expect, it } from "vitest";
import { findAgentByName } from "../../src/store/agents.ts";
import { type Browser, humanPlaneHarness } from "../helpers/human-plane.ts";

/**
 * Renaming an agent from its menu on the Agents page: a plain form, no
 * passkey, only for its owner. The dialog says which rules name it, and a
 * new name that rules already use gets a second look first.
 */

const form = (as: Browser, fields: Record<string, string> = {}): RequestInit & { as: Browser } => ({
  as,
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ csrf: as.csrf, ...fields }).toString(),
});

describe("renaming an agent in the web app", () => {
  it("renames with a plain form, and the agent keeps its id", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());
    const done = await h.fetch(`/agents/${h.agent.agentName}/rename`, form(owner, { to: "mbp16" }));
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toBe("/agents?renamed");
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16")?.id).toBe(h.agent.agentId);
    const page = await (await h.fetch("/agents?renamed", { as: owner })).text();
    expect(page).toContain("Renamed.");
    expect(page).toContain("mbp16");
  });

  it("says in the dialog how many rules name the agent", async () => {
    const h = humanPlaneHarness();
    h.setRules({ owner: `rules:\n  - match: { agent: ${h.agent.agentName} }\n    then: ask\n` });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch("/agents", { as: owner })).text();
    expect(page).toContain(`Rename ${h.agent.agentName}`);
    expect(page).toContain(`1 rule names ${h.agent.agentName} and will stop applying.`);
  });

  it("asks again when rules name the new name, then renames once confirmed", async () => {
    const h = humanPlaneHarness();
    h.setRules({
      owner:
        "rules:\n  - match: { agent: { matches: 'mbp.*' } }\n    then: allow\n" +
        `  - match: { agent: ${h.agent.agentName} }\n    then: deny\n`,
    });
    const owner = await h.signIn(await h.enroll());
    const url = `/agents/${h.agent.agentName}/rename`;
    const first = await h.fetch(url, form(owner, { to: "mbp16" }));
    expect(first.status).toBe(200);
    const warning = `1 rule names ${h.agent.agentName} and will stop applying. 1 rule names mbp16 and will start applying.`;
    expect(await first.text()).toContain(warning);
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16")).toBeNull();
    // A stale confirmation (the rules changed since) asks again.
    const stale = await h.fetch(url, form(owner, { to: "mbp16", confirmed: "old words" }));
    expect(stale.status).toBe(200);
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16")).toBeNull();
    // A name that would be refused gets no second look, even when a pattern matches it.
    expect((await h.fetch(url, form(owner, { to: "mbp 16" }))).status).toBe(400);
    const confirmed = await h.fetch(url, form(owner, { to: "mbp16", confirmed: warning }));
    expect(confirmed.status).toBe(303);
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16")?.id).toBe(h.agent.agentId);
  });

  it("refuses a taken name and someone else's agent", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());
    const url = `/agents/${h.agent.agentName}/rename`;
    const bad = await h.fetch(url, form(owner, { to: "bad name!" }));
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("wasn't renamed");
    h.addUser("sam", "admin");
    const sam = await h.signIn(await h.enroll("sam"));
    // Not even an admin renames another person's agent.
    expect((await h.fetch(url, form(sam, { to: "sams-now" }))).status).toBe(404);
    expect(findAgentByName(h.t.db, h.t.orgId, h.agent.agentName)).not.toBeNull();
  });
});
