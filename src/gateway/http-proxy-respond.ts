import type { Context } from "hono";
import type { HttpResponse } from "../definitions/http/definition.ts";
import type { PipelineResult } from "./pipeline/result.ts";

/** The HTTP proxy's answer for a pipeline result, in the spec's statuses. */

/** Statuses whose response can't carry a body. */
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

function bodyOf(upstream: HttpResponse): Buffer | null {
  if (NULL_BODY.has(upstream.status)) return null;
  return Buffer.from(upstream.body, "base64");
}

export function respond(c: Context, result: PipelineResult): Response {
  switch (result.status) {
    case "allowed": {
      const upstream = result.result as HttpResponse;
      return new Response(bodyOf(upstream), {
        status: upstream.status,
        // heel's own answers from the hide step (a hidden item) carry their own decision.
        headers: { "heel-decision": "allow", ...upstream.headers },
      });
    }
    case "pending":
      return c.json(
        {
          status: "pending",
          approvalId: result.approvalId,
          check: `/approvals/${result.approvalId}`,
        },
        202,
        { "heel-decision": "ask" },
      );
    case "denied":
      // An internal failure is the spec's 503 "heel error", not a rule's 403.
      if (result.reason === "internal") {
        return c.json({ status: "denied", reason: "heel error" }, 503, { "heel-decision": "deny" });
      }
      return c.json({ status: "denied", reason: result.reason, rule: result.rule }, 403, {
        "heel-decision": "deny",
      });
    case "paused":
      return c.json({ status: "paused", scope: result.scope }, 423, { "heel-decision": "paused" });
    case "expired":
      return c.json({ status: "expired", approvalId: result.approvalId }, 410);
    case "upstream_error":
      return c.json(
        {
          status: "upstream_error",
          upstreamStatus: result.upstreamStatus,
          ...(result.message !== undefined && { message: result.message }),
        },
        502,
      );
    case "upstream_outcome_unknown":
      return c.json({ status: "upstream_outcome_unknown" }, 502);
  }
}
