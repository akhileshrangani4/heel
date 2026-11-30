import { describe, expect, it } from "vitest";
import { STARTER_RULES } from "../../src/cli/init.ts";
import { loadRuleSet } from "../../src/config/rules.ts";
import { applyProposal } from "../../src/proposals/decide.ts";
import { previewProposal } from "../../src/proposals/preview.ts";
import { proposeRules } from "../../src/proposals/rules.ts";
import { serviceActions } from "../../src/requests/actions.ts";
import { coverage } from "../../src/requests/coverage.ts";
import { findProposal } from "../../src/store/proposals.ts";
import { NOW, ruleOf, setUp } from "./helpers.ts";

/**
 * Setup proposes rules before it asks for connections (#257). A rule naming
 * an account that isn't connected yet is added like any other, and the
 * connection request's page then shows what it does for that account.
 */

describe("rules proposed before the connection they name", () => {
  it("are added, and the request's coverage shows them", () => {
    const { t, who, paths, file } = setUp(STARTER_RULES);
    const noMerge = ruleOf({ match: { account: "github", tool: "merge_pull_request" } }, "deny");
    const outcome = proposeRules(t.db, who, { rules: [{ rule: noMerge, why: "I merge" }] }, NOW);
    if (!outcome.ok) throw new Error(outcome.message);
    const proposal = findProposal(t.db, t.orgId, outcome.proposalId);
    if (proposal === null) throw new Error("missing");
    const preview = previewProposal(proposal, file, "rules/owner.yaml", "my-agent");
    if (!preview.ok) throw new Error(preview.message);
    expect(applyProposal(t.db, proposal, file, preview, preview.sha, t.ownerId, NOW)).toEqual({
      ok: true,
    });

    const loaded = loadRuleSet(paths);
    if (!loaded.ok) throw new Error(loaded.message);
    const request = { provider: "github", alias: "github" };
    const extra = { grants: [], mode: "enforce", actions: serviceActions("github") };
    const covered = coverage(loaded.set, "owner", "my-agent", request, extra).actions;
    if (covered.kind !== "actions") throw new Error("expected GitHub's actions");
    const outcomeOf = (tool: string) => covered.actions.find((a) => a.tool === tool)?.outcome;
    expect(outcomeOf("merge_pull_request")).toBe("deny");
    expect(outcomeOf("create_issue")).toBe("ask");
  });
});
