import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rulesPaths } from "../../src/config/rules.ts";
import { proposeRules } from "../../src/proposals/rules.ts";
import { humanPlaneHarness } from "../helpers/human-plane.ts";
import { addAccount, tempDir } from "../helpers/store.ts";

/** #395: the proposal page warns about a rule naming a tool its MCP account doesn't have. */

const rule = (tool: string) =>
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  ({ match: { account: "railway", tool }, then: "allow" });

async function pageFor(tool: string, listed: readonly string[] | null) {
  const home = tempDir("heel-tool-names-");
  const dir = rulesPaths(home).ownersDir;
  mkdirSync(dir);
  writeFileSync(join(dir, "owner.yaml"), "rules:\n  - match: {}\n    then: ask\n");
  const h = humanPlaneHarness({ rulesHome: home, listedTools: () => listed });
  addAccount(h.t, "railway", "mcp:railway");
  const proposed = proposeRules(
    h.t.db,
    { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId: h.agent.agentId },
    { rules: [{ rule: rule(tool), why: "so I can see your projects" }] },
    h.clock.now,
  );
  if (!proposed.ok) throw new Error(proposed.problems.join("; "));
  const owner = await h.signIn(await h.enroll());
  return (await h.fetch(`/proposals/${proposed.proposalId}`, { as: owner })).text();
}

describe("a proposed rule naming an MCP tool", () => {
  it("that the server doesn't list gets a warning with the name it does list", async () => {
    const page = await pageFor("list_projects", ["list-projects", "deploy"]);
    expect(page).toContain('<p class="ap-warn" role="note">railway has no tool');
    expect(page).toContain("Did you mean &quot;list-projects&quot;?");
    // A warning only: the owner can still add it.
    expect(page).toContain("data-heel-ceremony");
  });

  it("that the server lists, or before heel has listed its tools, gets none", async () => {
    expect(await pageFor("list-projects", ["list-projects"])).not.toContain("has no tool");
    expect(await pageFor("list_projects", null)).not.toContain("has no tool");
  });
});
