import { describe, expect, it } from "vitest";
import type { ActivityRow } from "../../src/store/activity.ts";
import { activityRow } from "../../src/web/ui/activity-rows.ts";
import { toHtmlString } from "../../src/web/ui/html.ts";

/** A deny heel makes while reading the call never reads as a rule's deny on Activity (#389). */

function denyRow(reason: string): ActivityRow {
  return {
    id: 1,
    orgId: "org_1",
    at: new Date("2026-12-01T10:00:00Z"),
    kind: "deny",
    agentId: "agt_ci",
    ownerId: "usr_1",
    runId: null,
    scriptId: null,
    surface: "mcp",
    account: "github",
    provider: "github",
    tool: "merge_pull_request",
    action: null,
    args: {},
    callHash: "h",
    rule: null,
    approvalId: null,
    standingApprovalId: null,
    approverId: null,
    pauseScope: null,
    reason,
    mode: null,
    adapter: null,
  };
}

describe("Activity's rule line for a deny with no rule", () => {
  it("says a merge of a merged pull request was denied before any rule ran", () => {
    const shown = toHtmlString(activityRow(denyRow("already_merged")));
    expect(shown).toContain("denied before any rule ran");
    expect(shown).toContain("already merged");
    expect(shown).not.toContain("no rule matched");
  });

  it("still says no rule matched when the rules found none", () => {
    const shown = toHtmlString(activityRow(denyRow("no_rule_matched")));
    expect(shown).toContain("no rule matched");
    expect(shown).not.toContain("denied before any rule ran");
  });
});
