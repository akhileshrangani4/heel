import { chmodSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findRequest } from "../../src/store/agent-requests.ts";
import { findProposal } from "../../src/store/proposals.ts";
import { attribute } from "../helpers/human-plane.ts";
import { accountNamed } from "./helpers.ts";
import {
  bothBinding,
  challenge,
  confirm,
  OWNER_FILE,
  ruleOf,
  setUp,
} from "./with-rules-helpers.ts";

/**
 * A connection request and the agent's rule proposal that names it, on one
 * page with one passkey (#257 item 3).
 */

const KEY = { key: "ghp_test_key" };

describe("a connection request with the rules that name it", () => {
  it("I-57: shows every proposed rule in full, including those for other accounts, and the coverage with them", async () => {
    const { h, github } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${github}`, { as: owner })).text();
    expect(page).toContain("Proposed rules");
    // The agent's one line of why for the rules, in its words.
    expect(page).toContain("so setup asks before it connects");
    expect(page).toContain("This account");
    expect(page).toContain("Other accounts");
    // Each rule's YAML, whole: the one for github and the one for an account not asked for yet.
    expect(page).toContain("name: no-merge");
    expect(page).toContain("tool: merge_pull_request");
    expect(page).toContain("name: mail-sends-ask");
    expect(page).toContain("account: inbox-new");
    // The coverage is what the account gets with the rules in.
    expect(page).toContain("With these rules:");
    expect(page).toContain("Connect + add rules");
    expect(page).toContain("Connect only");
  });

  it("I-56, I-81: one passkey connects the account and adds every rule, linked to each other", async () => {
    const { h, file, github, proposalId } = setUp();
    const owner = await h.signIn(await h.enroll());
    const started = await challenge(h, owner, await bothBinding(h, owner, github));
    expect(started.status).toBe(200);
    const done = await confirm(h, owner, started, KEY);
    expect(done.status).toBe(200);
    expect(accountNamed(h, "gh-new")).toMatchObject({ provider: "github", status: "active" });
    expect(findRequest(h.t.db, h.t.orgId, github)).toMatchObject({ status: "approved" });
    expect(findProposal(h.t.db, h.t.orgId, proposalId)).toMatchObject({
      status: "applied",
      requestId: github,
    });
    const written = readFileSync(file, "utf8");
    expect(written).toContain("no-merge");
    expect(written).toContain("mail-sends-ask");
    // The rule history names both decisions.
    const history = await (await h.fetch("/rules/history", { as: owner })).text();
    expect(history).toContain(`/requests/${github}`);
    const after = await (await h.fetch(`/requests/${github}?approved`, { as: owner })).text();
    expect(after).toContain("Added with it");
  });

  it("I-56: refuses to sign a request or rules file that changed after the page was shown", async () => {
    const { h, file, github } = setUp();
    const owner = await h.signIn(await h.enroll());
    const binding = await bothBinding(h, owner, github);
    const changed = await challenge(h, owner, { ...binding, hash: "not-the-hash" });
    expect(changed.status).toBe(409);
    expect(await changed.text()).toContain("This request changed");
    chmodSync(file, 0o644);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(file, `${OWNER_FILE}  - name: later\n    match: {}\n    then: deny\n`);
    const edited = await challenge(h, owner, binding);
    expect(edited.status).toBe(409);
    expect(await edited.text()).toContain("Your rules file or the agent's workdirs changed");
  });

  it("I-81: a proposal the agent replaced after the challenge refuses the assertion, and nothing changes", async () => {
    const { h, file, github, proposalId, propose } = setUp();
    const owner = await h.signIn(await h.enroll());
    const started = await challenge(h, owner, await bothBinding(h, owner, github));
    propose([ruleOf({ name: "newer", match: { account: "gh-new" } }, "allow")]);
    const done = await confirm(h, owner, started, KEY);
    expect(done.status).toBe(409);
    expect(await done.text()).toContain("The agent replaced these rules");
    expect(accountNamed(h, "gh-new")).toBeUndefined();
    expect(findRequest(h.t.db, h.t.orgId, github)?.status).toBe("pending");
    expect(findProposal(h.t.db, h.t.orgId, proposalId)?.status).toBe("superseded");
    expect(readFileSync(file, "utf8")).toBe(OWNER_FILE);
  });

  it("I-81: a proposal replaced while heel checks the pasted key refuses it too", async () => {
    let replace = () => {};
    const { h, file, github, propose } = setUp({
      checkKey: async () => {
        replace();
        return { status: "ok" };
      },
    });
    replace = () => {
      propose([ruleOf({ name: "newer", match: { account: "gh-new" } }, "allow")]);
    };
    const owner = await h.signIn(await h.enroll());
    const started = await challenge(h, owner, await bothBinding(h, owner, github));
    const done = await confirm(h, owner, started, KEY);
    expect(done.status).toBe(409);
    expect(accountNamed(h, "gh-new")).toBeUndefined();
    expect(findRequest(h.t.db, h.t.orgId, github)?.status).toBe("pending");
    expect(readFileSync(file, "utf8")).toBe(OWNER_FILE);
  });

  it("I-81: when the rules can't be written, the account isn't connected either", async () => {
    const { h, file, github, proposalId } = setUp();
    const owner = await h.signIn(await h.enroll());
    const started = await challenge(h, owner, await bothBinding(h, owner, github));
    chmodSync(file, 0o444);
    try {
      const done = await confirm(h, owner, started, KEY);
      expect(done.status).toBe(409);
      expect(await done.text()).toContain("couldn't write");
    } finally {
      chmodSync(file, 0o644);
    }
    expect(accountNamed(h, "gh-new")).toBeUndefined();
    expect(findRequest(h.t.db, h.t.orgId, github)?.status).toBe("pending");
    expect(findProposal(h.t.db, h.t.orgId, proposalId)?.status).toBe("pending");
    expect(readFileSync(file, "utf8")).toBe(OWNER_FILE);
  });

  it("I-56: an approve-both assertion can't connect alone, and connecting alone leaves the rules waiting", async () => {
    const { h, file, github, proposalId } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${github}`, { as: owner })).text();
    // The two ceremonies have their own purposes: a combined challenge doesn't verify at /requests/confirm.
    const both = await challenge(h, owner, await bothBinding(h, owner, github));
    const { challengeId, options } = (await both.json()) as {
      challengeId: string;
      // biome-ignore lint/suspicious/noExplicitAny: WebAuthn options go straight to the authenticator.
      options: any;
    };
    const crossed = await h.fetch("/requests/confirm", {
      as: owner,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challengeId,
        response: owner.authenticator.assert(options, "https://heel.example.com"),
        ...KEY,
      }),
    });
    expect(crossed.status).toBe(401);
    expect(accountNamed(h, "gh-new")).toBeUndefined();

    const alone = await h.ceremony(
      owner,
      {
        url: "/requests/challenge",
        body: { requestId: github, hash: attribute(page, "data-hash") },
      },
      "/requests/confirm",
      KEY,
    );
    expect(alone.status).toBe(200);
    expect(accountNamed(h, "gh-new")).toBeDefined();
    expect(findProposal(h.t.db, h.t.orgId, proposalId)?.status).toBe("pending");
    expect(readFileSync(file, "utf8")).toBe(OWNER_FILE);
  });
});
