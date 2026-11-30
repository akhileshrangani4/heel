import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findProposal } from "../../src/store/proposals.ts";
import { removeAccount } from "../../src/vault/manage.ts";
import { accountNamed } from "./helpers.ts";
import { bothBinding, challenge, confirm, ruleOf, setUp } from "./with-rules-helpers.ts";

/** What the owner sees after approving a connection with its rules, and where it isn't offered. */

describe("after a connection and its rules are approved together", () => {
  it("I-57: a later connection the same proposal names shows its rules as added, not pending", async () => {
    const { h, github, ask, proposalId } = setUp();
    const inbox = ask("gmail", "inbox-new");
    const owner = await h.signIn(await h.enroll());
    // Before: the Gmail request's page offers the same proposal with it.
    const before = await (await h.fetch(`/requests/${inbox}`, { as: owner })).text();
    expect(before).toContain("With the rules it proposed");
    const started = await challenge(h, owner, await bothBinding(h, owner, github));
    expect((await confirm(h, owner, started, { key: "ghp_test_key" })).status).toBe(200);

    const after = await (await h.fetch(`/requests/${inbox}`, { as: owner })).text();
    expect(after).toContain("Already added");
    expect(after).toContain("active, not waiting");
    expect(after).toContain(`/proposals/${proposalId}`);
    expect(after).not.toContain("With the rules it proposed");
    expect(after).not.toContain("data-sha");
    // Its coverage is the rules now loaded: sending mail asks, from the added rule.
    expect(after).toContain("mail-sends-ask");
  });

  it("I-81: the rules stay when the account still needs a sign-in, and after it's removed", async () => {
    const { h, file, ask, proposalId } = setUp({
      rules: [
        ruleOf(
          { name: "mail-sends-ask", match: { account: "inbox-new", action: "email.send" } },
          "ask",
        ),
      ],
    });
    const inbox = ask("gmail", "inbox-new");
    const owner = await h.signIn(await h.enroll());
    const started = await challenge(h, owner, await bothBinding(h, owner, inbox));
    expect((await confirm(h, owner, started)).status).toBe(200);
    expect(accountNamed(h, "inbox-new")).toMatchObject({ status: "reconnect_required" });
    expect(findProposal(h.t.db, h.t.orgId, proposalId)?.status).toBe("applied");
    const page = await (await h.fetch(`/requests/${inbox}?approved`, { as: owner })).text();
    expect(page).toContain("Sign in to Gmail");
    expect(page).toContain("the rules stay");

    expect(removeAccount(h.t.db, h.t.orgId, "inbox-new", h.clock.now).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("mail-sends-ask");
  });

  it("isn't offered with a proposal whose rules name no account it asks for", async () => {
    const { h, github } = setUp({
      rules: [ruleOf({ name: "all-reads", match: { kind: "read" } }, "allow")],
    });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${github}`, { as: owner })).text();
    expect(page).not.toContain("With the rules it proposed");
    expect(page).not.toContain("data-sha");
    expect(page).toContain("Connect it");
    const refused = await challenge(h, owner, {
      requestId: github,
      hash: "x",
      proposalId: "x",
      sha: "x",
    });
    expect(refused.status).toBe(409);
  });

  it("I-56: the pending list has no approve or deny controls", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    const list = await (await h.fetch("/approvals", { as: owner })).text();
    expect(list).toContain("wants to connect");
    expect(list).not.toMatch(/<button[^>]*data-heel-ceremony/);
    expect(list).not.toContain("Connect and add rules");
  });
});
