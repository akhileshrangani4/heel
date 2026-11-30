import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rulesPaths } from "../../src/config/rules.ts";
import { proposeRules } from "../../src/proposals/rules.ts";
import { humanPlaneHarness } from "../helpers/human-plane.ts";
import { tempDir } from "../helpers/store.ts";

/** Each proposed rule's why sits next to that rule, not under Details. */

const rule = (name: string, action: string) =>
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  ({ name, match: { action }, then: "allow" });

describe("a rule change with a why for each rule", () => {
  it("shows each why in that rule's row", async () => {
    const home = tempDir("heel-rule-why-");
    const dir = rulesPaths(home).ownersDir;
    mkdirSync(dir);
    writeFileSync(
      join(dir, "owner.yaml"),
      "rules:\n  - name: asks\n    match: {}\n    then: ask\n",
    );
    const h = humanPlaneHarness({ rulesHome: home });
    const proposed = proposeRules(
      h.t.db,
      { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId: h.agent.agentId },
      {
        rules: [
          { rule: rule("read-mail", "email.read"), why: "so I can summarise your inbox" },
          { rule: rule("draft-mail", "email.draft"), why: "drafts never leave your account" },
        ],
      },
      h.clock.now,
    );
    if (!proposed.ok) throw new Error(proposed.problems.join("; "));

    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/proposals/${proposed.proposalId}`, { as: owner })).text();
    const list = /<ul class="ap-items" aria-label="Proposed rules">([\s\S]*?)<\/ul>/.exec(
      page,
    )?.[1];
    const rows = (list ?? "").split("</li>").filter((row) => row.includes("<li>"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("so I can summarise your inbox");
    expect(rows[1]).toContain("drafts never leave your account");
  });
});
