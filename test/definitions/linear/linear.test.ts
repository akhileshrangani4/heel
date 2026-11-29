import { describe, expect, it } from "vitest";
import {
  ENG_ISSUE,
  ENG_ONLY,
  ENG_TEAM,
  fakeLinear,
  KEY,
  mutations,
  OPS_ISSUE,
  setUp,
} from "./linear-setup.ts";

/** The Linear definition (D12b) through the real pipeline, against a fake GraphQL API. */

describe("the Linear definition", () => {
  it("comments on an issue in an allowed team, on the id it read, with the key as sent", async () => {
    const h = setUp(ENG_ONLY);
    const result = await h.call("add_comment", { issue: "ENG-1", body: "on it" });
    expect(result.status).toBe("allowed");
    expect(mutations(h.sent)[0]?.variables).toEqual({
      input: { issueId: ENG_ISSUE, body: "on it" },
    });
    expect(h.sent[0]?.auth).toBe(KEY);
  });

  it("denies a comment in a team the rule doesn't name", async () => {
    const h = setUp(ENG_ONLY);
    expect((await h.call("add_comment", { issue: OPS_ISSUE, body: "x" })).status).toBe("denied");
    expect(mutations(h.sent)).toEqual([]);
  });

  it("creates an issue in a team it resolves by key", async () => {
    const h = setUp(ENG_ONLY);
    const result = await h.call("create_issue", { team: "eng", title: "Fix it" });
    expect(result.status).toBe("allowed");
    expect(mutations(h.sent)[0]?.variables).toEqual({
      input: { teamId: ENG_TEAM, title: "Fix it" },
    });
  });

  it("denies a team that doesn't exist as not available", async () => {
    const h = setUp(ENG_ONLY);
    expect(await h.call("create_issue", { team: "NOPE", title: "x" })).toEqual({
      status: "denied",
      reason: "not_available",
      rule: null,
    });
  });

  it("asks before a delete, and denies an issue that isn't there", async () => {
    const h = setUp(ENG_ONLY);
    expect((await h.call("delete_issue", { issue: "ENG-1" })).status).toBe("pending");
    expect(await h.call("delete_issue", { issue: "ENG-999" })).toEqual({
      status: "denied",
      reason: "not_available",
      rule: null,
    });
  });

  it("I-42: denies an issue Linear answers as null, with no error, as not available", async () => {
    const h = setUp(ENG_ONLY);
    expect(await h.call("add_comment", { issue: "ENG-404", body: "x" })).toEqual({
      status: "denied",
      reason: "not_available",
      rule: null,
    });
    expect(h.sent.map((s) => s.variables["id"])).toContain("ENG-404");
    expect(mutations(h.sent)).toEqual([]);
  });

  it("lets a rule name the project", async () => {
    const h = setUp(
      `rules:\n  - match: { action: linear.issue.update, project: 44444444-4444-4444-8444-444444444444 }\n    then: allow\n`,
    );
    expect((await h.call("update_issue", { issue: OPS_ISSUE, title: "t" })).status).toBe("allowed");
    expect((await h.call("update_issue", { issue: ENG_ISSUE, title: "t" })).status).toBe("denied");
  });

  it("doesn't offer moving an issue to another team or project", async () => {
    const h = setUp(ENG_ONLY);
    expect(await h.call("update_issue", { issue: "ENG-1", project_id: OPS_ISSUE })).toMatchObject({
      reason: "unsupported",
    });
  });

  it("refuses a delete that would trash a sub-issue in another team", async () => {
    const h = setUp(
      "rules:\n  - match: { action: linear.issue.delete }\n    then: allow\n",
      fakeLinear({
        children: { [ENG_ISSUE]: [{ id: OPS_ISSUE, team: { key: "OPS" }, project: null }] },
      }),
    );
    expect(await h.call("delete_issue", { issue: "ENG-1" })).toMatchObject({
      reason: "unsupported",
    });
    expect(mutations(h.sent)).toEqual([]);
  });

  it("counts sub-issues in the same team as items of the delete", async () => {
    const child = "33333333-3333-4333-8333-333333333333";
    const h = setUp(
      "rules:\n  - match: { action: linear.issue.delete, items: { over: 1 } }\n    then: deny\n  - match: { action: linear.issue.delete }\n    then: allow\n",
      fakeLinear({
        children: { [ENG_ISSUE]: [{ id: child, team: { key: "ENG" }, project: null }] },
      }),
    );
    expect((await h.call("delete_issue", { issue: "ENG-1" })).status).toBe("denied");
  });

  it("sends nothing when the issue moved after heel checked it", async () => {
    const h = setUp(ENG_ONLY, fakeLinear({ moveAfterRead: true }));
    expect(await h.call("add_comment", { issue: "ENG-1", body: "x" })).toEqual({
      status: "upstream_error",
      upstreamStatus: 400,
      body: { errors: ["the issue moved to another team or project after heel checked it"] },
    });
    expect(mutations(h.sent)).toEqual([]);
  });

  it("matches a team written in lower case", async () => {
    const h = setUp(
      "rules:\n  - match: { action: linear.comment, team: eng }\n    then: deny\n  - match: {}\n    then: allow\n",
    );
    expect((await h.call("add_comment", { issue: "ENG-1", body: "x" })).status).toBe("denied");
  });
});
