import { describe, expect, it } from "vitest";
import { ENG_ONLY, fakeLinear, mutations, setUp } from "./linear-setup.ts";

/**
 * The Linear definition (D12b) against a fake GraphQL API: what heel reports
 * when Linear refuses a call or answers it unclearly.
 */

describe("the Linear definition", () => {
  it("reports Linear's refusal as an upstream error", async () => {
    const h = setUp(ENG_ONLY, fakeLinear({ refuse: true }));
    expect(await h.call("add_comment", { issue: "ENG-1", body: "x" })).toEqual({
      status: "upstream_error",
      upstreamStatus: 400,
      body: { errors: ["Argument Validation Error"] },
    });
  });

  it.each([
    [
      "an HTTP 429, as a refusal with status 400",
      () => new Response("", { status: 429 }),
      { status: "upstream_error", upstreamStatus: 400, body: { errors: ["rate limited"] } },
    ],
    [
      "success: false, as a refusal",
      () => Response.json({ data: { commentCreate: { success: false } } }),
      {
        status: "upstream_error",
        upstreamStatus: 400,
        body: { errors: ["commentCreate didn't succeed"] },
      },
    ],
    [
      "data alongside errors, as unknown",
      () =>
        Response.json({
          data: { commentCreate: { success: true, comment: { id: "c1", url: "u" } } },
          errors: [{ message: "partial" }],
        }),
      { status: "upstream_outcome_unknown" },
    ],
    [
      "an HTTP 5xx, as unknown",
      () => new Response("", { status: 503 }),
      { status: "upstream_outcome_unknown" },
    ],
  ])("reports a mutation Linear answers with %s", async (_label, mutation, expected) => {
    const h = setUp(ENG_ONLY, fakeLinear({ mutation }));
    expect(await h.call("add_comment", { issue: "ENG-1", body: "x" })).toEqual(expected);
    expect(mutations(h.sent)).toHaveLength(1);
  });
});
