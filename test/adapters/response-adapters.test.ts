import { describe, expect, it } from "vitest";
import type { Call } from "../../src/core/call.ts";
import type { ResponseAdapter } from "../../src/gateway/pipeline/ports.ts";
import { pipelineHarness } from "../helpers/pipeline.ts";
import { ALLOW_SENDS, SEND } from "./sends.ts";

describe("response adapters", () => {
  function responseAdapter(
    name: string,
    answer: (call: Call, result: unknown) => unknown,
  ): ResponseAdapter & { seen: unknown[] } {
    const seen: unknown[] = [];
    return {
      name,
      seen,
      check: async (call, result) => {
        seen.push(result);
        return answer(call, result);
      },
    };
  }

  it("see only what hiding left, and pass it through", async () => {
    const adapter = responseAdapter("dlp", () => ({ decision: "pass" }));
    const h = pipelineHarness({ owner: ALLOW_SENDS, responseAdapters: [adapter] });
    h.provider.hide = async () => ({ ran: "send", hidden: 1 });

    const result = await h.call({ args: SEND });

    expect(result).toMatchObject({ status: "allowed", result: { ran: "send", hidden: 1 } });
    expect(adapter.seen).toEqual([{ ran: "send", hidden: 1 }]);
    expect(h.stages.slice(-3)).toEqual(["execute", "hide", "respond"]);
  });

  it("withhold a result: the call ran and stays counted, and the agent gets nothing of it", async () => {
    const h = pipelineHarness({
      owner: ALLOW_SENDS,
      responseAdapters: [
        responseAdapter("first", () => ({ decision: "pass" })),
        responseAdapter("dlp", () => ({ decision: "withhold", reason: "contains a card number" })),
      ],
    });

    const result = await h.call({ args: SEND });

    expect(result).toEqual({
      status: "denied",
      reason: "response_withheld",
      rule: null,
      adapter: "dlp",
      executed: true,
    });
    expect(h.provider.executed).toHaveLength(1);
    expect(h.counts()).toHaveLength(1);
  });

  it("withhold the result when one throws", async () => {
    const h = pipelineHarness({
      owner: ALLOW_SENDS,
      responseAdapters: [responseAdapter("broken", () => Promise.reject(new Error("down")))],
    });

    const result = await h.call({ args: SEND });

    expect(result).toMatchObject({
      status: "denied",
      reason: "response_withheld",
      adapter: "broken",
    });
  });
});
