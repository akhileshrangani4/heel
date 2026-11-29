import { describe, expect, it } from "vitest";
import { accountModule } from "../../src/codemode/stubs.ts";
import { GITHUB_TOOLS } from "../../src/definitions/github/definition.ts";
import { isWorkflowPath } from "../../src/definitions/github/writes.ts";
import { MERGE_GREEN, setUp } from "./github-setup.ts";

/** The GitHub definition (D11) through the real pipeline, against a fake GitHub API. */

/** A broad allow: it can still never admit a persistence call (I-70). */
const BROAD = `rules:
  - match: { action: github.push }
    then: allow
  - match: { repo: acme/web }
    then: allow
`;

describe("the GitHub definition", () => {
  it("lists issues with when they were opened and updated, in the shape its stub names (T14, T15)", async () => {
    const h = setUp(MERGE_GREEN);
    const result = await h.call("list_issues", { repo: "acme/web" });
    expect(result.status).toBe("allowed");
    const { issues } = (result as { result: { issues: Record<string, unknown>[] } }).result;
    // The pull request GitHub mixes in is left out.
    expect(issues.map((i) => i["number"])).toEqual([7]);
    expect(issues[0]).toMatchObject({
      created_at: "2026-11-20T10:00:00Z",
      updated_at: "2026-11-21T09:00:00Z",
      closed_at: null,
      comments: 3,
    });

    const listed = GITHUB_TOOLS.find((tool) => tool.name === "list_issues");
    const named = /\[(\{[^}]*\})/.exec(listed?.description ?? "")?.[1] ?? "";
    const keys = [...named.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(Object.keys(issues[0] ?? {}).sort()).toEqual([...keys].sort());

    // The outputSchema names the same keys (C5).
    const schema = listed?.outputSchema as {
      properties: { issues: { items: { properties: Record<string, unknown> } } };
    };
    expect(Object.keys(schema.properties.issues.items.properties).sort()).toEqual(
      Object.keys(issues[0] ?? {}).sort(),
    );

    const stubs = accountModule("github", GITHUB_TOOLS)?.stubs ?? "";
    expect(stubs).toContain('Returns {"issues": [{"number", "title"');
  });

  it("leaves a read GitHub answers 404 while it runs unknown", async () => {
    const h = setUp(MERGE_GREEN);
    const result = await h.call("get_pull_request", { repo: "acme/web", number: 404 });
    expect(result).toEqual({ status: "upstream_outcome_unknown" });
  });

  it("sets repo on every call, so a rule on one repo doesn't reach another", async () => {
    const h = setUp(MERGE_GREEN);
    expect(
      (await h.call("add_comment", { repo: "acme/web", number: 12, body: "lgtm" })).status,
    ).toBe("allowed");
    expect(
      (await h.call("add_comment", { repo: "acme/secret", number: 1, body: "lgtm" })).status,
    ).toBe("denied");
  });

  it("marks a workflow file as persistence, so a broad push allow doesn't cover it", async () => {
    expect(isWorkflowPath(".github/workflows/ci.yml")).toBe(true);
    expect(isWorkflowPath(".GitHub/Workflows/x.yml")).toBe(true);
    expect(isWorkflowPath("src/.github/workflows/x.yml")).toBe(false);
    const h = setUp(BROAD);
    const plain = await h.call("put_file", {
      repo: "acme/web",
      path: "README.md",
      content: "hi",
      message: "docs",
      branch: "main",
    });
    expect(plain.status).toBe("allowed");
    const workflow = await h.call("put_file", {
      repo: "acme/web",
      path: ".github/workflows/cron.yml",
      content: "on: schedule",
      message: "ci",
      branch: "main",
    });
    expect(workflow.status).toBe("denied");
  });

  it.each([
    ["a repo with a path segment", { repo: "acme/../web", number: 1 }],
    ["an extra argument", { repo: "acme/web", number: 1, bypass: true }],
  ])("refuses %s", async (_label, args) => {
    const h = setUp(MERGE_GREEN);
    expect(await h.call("get_pull_request", args)).toMatchObject({
      status: "denied",
      reason: "unsupported",
    });
  });

  it("refuses a file path that leaves the repo", async () => {
    const h = setUp(MERGE_GREEN);
    const result = await h.call("put_file", {
      repo: "acme/web",
      path: "../../etc/passwd",
      content: "x",
      message: "x",
      branch: "main",
    });
    expect(result).toMatchObject({ status: "denied", reason: "unsupported" });
  });
});
