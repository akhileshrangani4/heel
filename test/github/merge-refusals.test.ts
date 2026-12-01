import { describe, expect, it } from "vitest";
import { denialText } from "../../src/codemode/futures.ts";
import { decisionFor } from "../../src/gateway/mcp/results.ts";
import { readAuditPage } from "../../src/store/audit.ts";
import { fakeGitHub, HEAD, setUp } from "./github-setup.ts";

/**
 * A merge heel won't send because of the pull request itself (#389):
 * already merged, closed, or its head moved. Each has its own reason and a
 * plain message, and none reads as a rule's deny.
 */

/** A rule that would deny every merge: these refusals come before it. */
const NEVER_MERGE = `rules:
  - name: never-merge
    match: { action: github.merge }
    then: deny
  - match: { action: github.read }
    then: allow
`;

const NOTHING_RAN = "No rule was checked and nothing ran.";

describe("merging a pull request heel can't merge", () => {
  it.each([
    [
      "already merged",
      { state: "closed", merged: true },
      "already_merged",
      "PR #12 is already merged.",
    ],
    ["closed", { state: "closed", merged: false }, "not_open", "PR #12 is closed."],
  ] as const)("names a pull request that is %s", async (_label, pull, reason, says) => {
    const h = setUp(NEVER_MERGE, fakeGitHub({ pull }));
    const result = await h.call("merge_pull_request", { repo: "acme/web", number: 12 });
    expect(result).toEqual({
      status: "denied",
      reason,
      rule: null,
      detail: `${says} ${NOTHING_RAN}`,
    });
    // Refused on the read of the pull request: no file list, no merge.
    expect(h.sent.map((s) => s.path)).toEqual(["/repos/acme/web/pulls/12"]);
  });

  it("says a merged pull request is merged even when expected_sha is stale", async () => {
    const h = setUp(NEVER_MERGE, fakeGitHub({ pull: { state: "closed", merged: true } }));
    const result = await h.call("merge_pull_request", {
      repo: "acme/web",
      number: 12,
      expected_sha: "b".repeat(40),
    });
    expect(result).toMatchObject({ status: "denied", reason: "already_merged" });
  });

  it("names the head when it isn't the expected_sha", async () => {
    const h = setUp(NEVER_MERGE);
    const result = await h.call("merge_pull_request", {
      repo: "acme/web",
      number: 12,
      expected_sha: "b".repeat(40),
    });
    expect(result).toEqual({
      status: "denied",
      reason: "head_moved",
      rule: null,
      detail: `PR #12's head is ${HEAD}, not the expected_sha you passed. ${NOTHING_RAN}`,
    });
    expect(h.sent.some((s) => s.method === "PUT")).toBe(false);
  });

  it("still lets the rules decide an open pull request at the expected head", async () => {
    const h = setUp(NEVER_MERGE);
    const result = await h.call("merge_pull_request", {
      repo: "acme/web",
      number: 12,
      expected_sha: HEAD,
    });
    expect(result).toMatchObject({ status: "denied", reason: "rule" });
  });

  it("tells the agent why, over MCP and in run_code", async () => {
    const h = setUp(NEVER_MERGE, fakeGitHub({ pull: { state: "closed", merged: true } }));
    const result = await h.call("merge_pull_request", { repo: "acme/web", number: 12 });
    if (result.status !== "denied") throw new Error("expected a deny");
    const label = { tool: "merge_pull_request", account: "github", native: true };
    expect(decisionFor(result, label).message).toBe(
      `heel denied merge_pull_request on github (already merged). PR #12 is already merged. ${NOTHING_RAN}`,
    );
    expect(denialText("merge_pull_request on github", result)).toBe(
      `heel denied merge_pull_request on github (already merged): PR #12 is already merged. ${NOTHING_RAN}`,
    );
  });

  it("records the reason in the audit log with no rule", async () => {
    const h = setUp(NEVER_MERGE, fakeGitHub({ pull: { state: "closed", merged: false } }));
    await h.call("merge_pull_request", { repo: "acme/web", number: 12 });
    const rows = readAuditPage(h.db, {
      orgId: h.orgId,
      afterId: 0,
      throughId: Number.MAX_SAFE_INTEGER,
      limit: 10,
    });
    expect(rows.map((r) => ({ kind: r.kind, reason: r.reason, rule: r.rule }))).toEqual([
      { kind: "deny", reason: "not_open", rule: null },
    ]);
  });
});
