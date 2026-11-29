import { describe, expect, it } from "vitest";
import { OUTLOOK_TOOLS } from "../../../src/definitions/outlook/definition.ts";
import { ALL, FAMILY, setUp } from "./outlook-setup.ts";

/**
 * The Outlook definition (D9b) through the real pipeline, against a fake
 * Graph mailbox: its tools, and reads with hiding.
 */

describe("Outlook tools", () => {
  it("I-20: marks only the read tools read-only", () => {
    expect(
      OUTLOOK_TOOLS.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name),
    ).toEqual([
      "search",
      "get_message",
      "get_thread",
      "list_folders",
      "list_rules",
      "list_send_as",
      "list_calendars",
      "list_events",
      "get_event",
    ]);
  });
});

describe("reads", () => {
  it("I-41: search drops hidden messages (by category) and counts them", async () => {
    const h = setUp(`${ALL}${FAMILY}`);
    const result = await h.call("search", { query: "" });
    expect(result).toMatchObject({ status: "allowed", result: { hidden: { count: 1 } } });
    expect(JSON.stringify(result)).not.toContain("sarah@example.com");
  });

  it("I-42: get_message refuses a hidden and a missing message the same way", async () => {
    const h = setUp(`${ALL}${FAMILY}`);
    const hidden = await h.call("get_message", { message_id: "o3" });
    expect(hidden).toEqual({ status: "denied", reason: "not_available", rule: null });
    expect(await h.call("get_message", { message_id: "nope" })).toEqual(hidden);
  });

  it("get_thread returns the conversation in order, with folder names as labels", async () => {
    const h = setUp();
    expect(await h.call("get_thread", { conversation_id: "c1" })).toMatchObject({
      status: "allowed",
      result: {
        messages: [
          { id: "o1", labels: ["Sent Items"] },
          { id: "o2", labels: ["Inbox"] },
        ],
        hidden: { count: 0 },
      },
    });
  });

  it("refuses a paging link that points anywhere but this mailbox on Graph", async () => {
    const h = setUp();
    const result = await h.call("search", {
      query: "",
      page_token: "https://evil.example/collect",
    });
    expect(result).toMatchObject({ status: "denied", reason: "unsupported" });
    expect(h.graph.requests.some((r) => r.includes("evil"))).toBe(false);
  });
});
