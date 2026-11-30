import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rulesPaths } from "../../src/config/rules.ts";
import { proposeRules } from "../../src/proposals/rules.ts";
import { requestConnection } from "../../src/requests/connection.ts";
import { humanPlaneHarness } from "../helpers/human-plane.ts";
import { tempDir } from "../helpers/store.ts";

/** Setup asks the owner to add its rules first, so Approvals lists them first. */

describe("the Approvals list", () => {
  it("shows rule changes above agent requests", async () => {
    const home = tempDir("heel-approvals-order-");
    const dir = rulesPaths(home).ownersDir;
    mkdirSync(dir);
    writeFileSync(
      join(dir, "owner.yaml"),
      "rules:\n  - name: asks\n    match: {}\n    then: ask\n",
    );
    const h = humanPlaneHarness({ rulesHome: home });
    const who = { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId: h.agent.agentId };
    const asked = requestConnection(
      h.t.db,
      who,
      { service: "gmail", alias: "inbox-new", why: "so I can triage your work mail" },
      h.clock.now,
    );
    if (!asked.ok) throw new Error(asked.message);
    const proposed = proposeRules(
      h.t.db,
      who,
      {
        rules: [
          {
            // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
            rule: { name: "read-mail", match: { action: "email.read" }, then: "allow" },
            why: "so I can summarise your inbox",
          },
        ],
      },
      h.clock.now,
    );
    if (!proposed.ok) throw new Error(proposed.problems.join("; "));

    const owner = await h.signIn(await h.enroll());
    const list = await (await h.fetch("/approvals", { as: owner })).text();
    const changes = list.indexOf('id="req-rule-changes"');
    expect(changes).toBeGreaterThan(-1);
    expect(list.indexOf('id="req-connections"')).toBeGreaterThan(changes);
  });
});
