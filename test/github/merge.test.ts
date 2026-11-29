import { describe, expect, it } from "vitest";
import { fakeGitHub, HEAD, MERGE_GREEN, setUp } from "./github-setup.ts";

/** GitHub merges (D11) through the real pipeline, against a fake GitHub API. */

describe("the GitHub definition", () => {
  it("merges at the head heel read, after checks pass on it", async () => {
    const h = setUp(MERGE_GREEN);
    const result = await h.call("merge_pull_request", {
      repo: "Acme/Web",
      number: 12,
      method: "squash",
    });
    expect(result.status).toBe("allowed");
    const merge = h.sent.find((s) => s.method === "PUT");
    expect(merge?.path).toBe("/repos/acme/web/pulls/12/merge");
    expect(merge?.body).toMatchObject({ sha: HEAD, merge_method: "squash" });
    expect(h.sent.map((s) => s.path)).toContain(`/repos/acme/web/commits/${HEAD}/check-runs`);
    // The fake answers classic branch protection 404: no protection, not a failed lookup.
    expect(h.sent.map((s) => s.path)).toContain(
      "/repos/acme/web/branches/main/protection/required_status_checks",
    );
  });

  it("treats a merge that lands a workflow as persistence", async () => {
    const h = setUp(
      MERGE_GREEN,
      fakeGitHub({ files: [{ filename: ".github/workflows/cron.yml" }] }),
    );
    const result = await h.call("merge_pull_request", { repo: "acme/web", number: 12 });
    expect(result).toMatchObject({ status: "denied", reason: "persistence_unnamed" });
    expect(h.sent.some((s) => s.method === "PUT")).toBe(false);
  });

  it("refuses a ref that walks the API path", async () => {
    const h = setUp(MERGE_GREEN);
    for (const ref of ["..", ".", "a/../b", "-x", "main.lock"]) {
      const result = await h.call("list_check_runs", { repo: "acme/web", ref });
      expect(result, ref).toMatchObject({ status: "denied", reason: "unsupported" });
    }
  });

  it("doesn't merge when a check fails", async () => {
    const h = setUp(MERGE_GREEN, fakeGitHub({ checks: "fail" }));
    const result = await h.call("merge_pull_request", { repo: "acme/web", number: 12 });
    expect(result.status).toBe("denied");
    expect(h.sent.some((s) => s.method === "PUT")).toBe(false);
  });

  it("denies a merge on a pull request that isn't there, before rules", async () => {
    const h = setUp(MERGE_GREEN);
    const result = await h.call("merge_pull_request", { repo: "acme/web", number: 404 });
    expect(result).toEqual({ status: "denied", reason: "not_available", rule: null });
  });

  it("passes GitHub's refusal of a merge through as an upstream error", async () => {
    const h = setUp(MERGE_GREEN, fakeGitHub({ mergeStatus: 409 }));
    const result = await h.call("merge_pull_request", { repo: "acme/web", number: 12 });
    expect(result).toEqual({
      status: "upstream_error",
      upstreamStatus: 409,
      body: { merged: true, sha: "d".repeat(40) },
    });
  });

  it.each([
    [
      "refused, with the text of an answer that isn't JSON",
      () => new Response("Merge conflict", { status: 405 }),
      { status: "upstream_error", upstreamStatus: 405, body: "Merge conflict" },
    ],
    [
      "refused on a 408, like any 4xx",
      () => Response.json({ message: "timeout" }, { status: 408 }),
      { status: "upstream_error", upstreamStatus: 408, body: { message: "timeout" } },
    ],
    [
      "unknown on a 5xx",
      () => Response.json({ message: "Server Error" }, { status: 502 }),
      { status: "upstream_outcome_unknown" },
    ],
  ])("a failed merge comes back %s", async (_label, mergeAnswer, expected) => {
    const h = setUp(MERGE_GREEN, fakeGitHub({ mergeAnswer }));
    const result = await h.call("merge_pull_request", { repo: "acme/web", number: 12 });
    expect(result).toEqual(expected);
  });
});
