import { describe, expect, it } from "vitest";
import { allowLabel, STANDING_DURATIONS } from "../../src/web/ui/approval-decide.ts";
import { DENIED_DRAFT_REQUEST } from "../../src/web/ui/preview/call-edge-fixtures.ts";
import {
  APPROVED_REQUEST,
  DENIED_REQUEST,
  EXECUTED_REQUEST,
  EXPIRED_REQUEST,
  ORG_REQUEST,
  PENDING_REQUEST,
} from "../../src/web/ui/preview/call-fixtures.ts";
import { STORIES } from "../../src/web/ui/preview/component-stories.ts";
import { AGENT_PAUSE } from "../../src/web/ui/preview/fixtures.ts";
import { renderStory } from "../../src/web/ui/preview/stories.ts";
import { dom, text } from "../helpers/dom.ts";
import { button, DECIDE, render } from "./approval-request-helpers.ts";

describe("ApprovalRequest", () => {
  describe("I-56: decisions only start the passkey ceremony", () => {
    const decisionStates = STORIES.filter((s) => s.component === "approval-request");

    it.each(decisionStates.map((s) => [s.state, s] as const))(
      "I-56: %s has no control that decides without a ceremony",
      (_state, story) => {
        const doc = dom(renderStory(story, "light"));
        const main = doc.querySelector("main");
        if (!main) throw new Error("no main");
        // No form, submit control or link on the page can carry a decision.
        for (const form of main.querySelectorAll("form")) {
          expect(form.getAttribute("action") ?? "").not.toMatch(/approv|decid|deny|resume/i);
        }
        expect(
          main.querySelectorAll("input[type=submit], button[type=submit], button:not([type])"),
        ).toHaveLength(0);
        for (const a of main.querySelectorAll("a[href]")) {
          // The breadcrumb back to the list is a plain GET of the list, never a decision.
          if (a.closest(".ap-crumbs") && a.getAttribute("href") === "/approvals") continue;
          expect(a.getAttribute("href") ?? "").not.toMatch(/approv|decid|deny/i);
        }
        // Every decision button is a plain button that names its ceremony handler.
        for (const b of main.querySelectorAll("button")) {
          expect(b.getAttribute("type")).toBe("button");
          expect(b.closest("form")).toBeNull();
          expect(b.getAttribute("data-heel-ceremony")).toMatch(
            /^(approve-once|approve-standing|deny)$/,
          );
          expect(b.getAttribute("data-heel-handler")).toBe("decide");
        }
      },
    );

    it("I-56: buttons call the handler named by the onDecide prop, bound to id and call hash", () => {
      const doc = render(PENDING_REQUEST);
      const buttons = [...doc.querySelectorAll("button")];
      // Approve once, then one allow button per choice (CSS shows the chosen one), then Deny.
      const intents = buttons.map((b) => b.getAttribute("data-heel-ceremony"));
      expect(intents[0]).toBe("approve-once");
      expect(intents.at(-1)).toBe("deny");
      expect(new Set(intents.slice(1, -1))).toEqual(new Set(["approve-standing"]));
      for (const b of buttons) {
        expect(b.getAttribute("data-heel-handler")).toBe(DECIDE.handler);
        expect(b.getAttribute("data-approval-id")).toBe(PENDING_REQUEST.id);
        expect(b.getAttribute("data-call-hash")).toBe(PENDING_REQUEST.callHash);
        const help = doc.getElementById(b.getAttribute("aria-describedby") ?? "");
        expect(text(help)).toMatch(/passkey/i);
      }
    });

    it("I-56: each allow button signs exactly the scope and length its label names", () => {
      const doc = render(PENDING_REQUEST);
      const allows = [...doc.querySelectorAll("button[data-heel-ceremony='approve-standing']")];
      expect(allows).toHaveLength(12);
      for (const b of allows) {
        const options = doc.getElementById(b.getAttribute("data-heel-options") ?? "");
        expect(options?.tagName.toLowerCase()).toBe("fieldset");
        const value = (name: string) =>
          options?.querySelector(`input[type=hidden][name=${name}]`)?.getAttribute("value") ?? "";
        const scope = value("scope") as "exact_call" | "rule" | "run";
        expect(text(b)).toBe(allowLabel(scope, value("duration")));
      }
    });
  });

  it("offers 1 h, 1 day, 7 days and 30 days; just once first, then exact call, rule or run; at most 30 days", () => {
    const doc = render(PENDING_REQUEST);
    const menu = doc.querySelector(".ap-menu");
    const durations = [...(menu?.querySelectorAll("input[name=duration]") ?? [])].map((o) =>
      o.getAttribute("value"),
    );
    expect(durations).toEqual(STANDING_DURATIONS.map((d) => d.value));
    expect(durations).toEqual(["1h", "1d", "7d", "30d"]);
    const scopes = [...(menu?.querySelectorAll("input[name=scope]") ?? [])].map((r) =>
      r.getAttribute("value"),
    );
    expect(scopes).toEqual(["once", "exact_call", "rule", "run"]);
    const runless = render({ ...PENDING_REQUEST, runId: null });
    expect(
      [...runless.querySelectorAll(".ap-menu input[name=scope]")].map((r) =>
        r.getAttribute("value"),
      ),
    ).toEqual(["once", "exact_call", "rule"]);
    // The narrowest choice is the default; the broad ones are marked and say what they cover.
    expect(menu?.querySelector("input[value=once]")?.hasAttribute("checked")).toBe(true);
    const broad = [...(menu?.querySelectorAll(".choice.is-broad") ?? [])].map((c) => text(c));
    expect(broad[0]).toBe("Anything ‘client sends ask’ asks about Broad");
    expect(text(menu)).toContain("At most 30 days");
    expect(text(menu)).not.toMatch(/standing|rules\/|yaml/i);
  });

  it("org asks are approve-once only, with no standing option (Q-A7)", () => {
    const doc = render(ORG_REQUEST);
    expect(button(doc, "approve-once")).not.toBeNull();
    expect(button(doc, "approve-standing")).toBeNull();
    expect(doc.querySelector(".ap-menu")).toBeNull();
    expect(text(doc)).toContain("Only an org admin can approve, once");
  });

  it("I-61: while paused, approving is disabled and deny stays available", () => {
    const doc = render(PENDING_REQUEST, { pause: AGENT_PAUSE });
    expect(button(doc, "approve-once")?.hasAttribute("disabled")).toBe(true);
    for (const b of doc.querySelectorAll("button[data-heel-ceremony='approve-standing']")) {
      expect(b.hasAttribute("disabled")).toBe(true);
    }
    expect(doc.querySelector(".ap-menu fieldset")?.hasAttribute("disabled")).toBe(true);
    expect(button(doc, "deny")?.hasAttribute("disabled")).toBe(false);
    expect(text(doc)).toContain("agent inbox-bot is paused, so you can only deny");
  });

  it("I-56: the enabled Deny button describes its own passkey check while paused", () => {
    const doc = render(PENDING_REQUEST, { pause: AGENT_PAUSE });
    const help = button(doc, "deny")?.getAttribute("aria-describedby");
    expect(text(doc.getElementById(help ?? ""))).toBe("Your passkey confirms this decision.");
  });

  it("I-53, I-54, I-55: an unused approval only covers the same call once, before expiry", () => {
    expect(text(render(APPROVED_REQUEST).querySelector(".ap-details"))).toContain(
      "Valid once before expiry if this rule still asks about the same call.",
    );
  });

  it("I-55: an expired request can't be approved: it has no decision control at all", () => {
    const doc = render(EXPIRED_REQUEST);
    expect(doc.querySelectorAll("button")).toHaveLength(0);
    expect(doc.querySelectorAll("[data-heel-ceremony]")).toHaveLength(0);
    expect(text(doc.querySelector("h1"))).toBe("Expired");
  });

  it.each([
    ["approved", APPROVED_REQUEST, "Approved"],
    ["denied", DENIED_REQUEST, "Denied"],
    ["denied draft", DENIED_DRAFT_REQUEST, "Denied"],
    ["executed", EXECUTED_REQUEST, "Ran"],
    ["expired", EXPIRED_REQUEST, "Expired"],
  ] as const)("a decided (%s) request is one word, then what was asked", (_s, request, word) => {
    const doc = render(request);
    expect(doc.querySelectorAll("button")).toHaveLength(0);
    // The word and nothing else.
    expect(text(doc.querySelector("h1"))).toBe(word);
    expect(text(doc.querySelector(".ap-outcome"))).toBe(word);
    // Then the ask in one sentence, naming the agent once, and the agent's words whole.
    expect(text(doc.querySelector(".ap-why"))).toMatch(new RegExp(`^${request.agent} asked to `));
    expect(text(doc.querySelector("blockquote"))).toBe(request.reason);
    // The way back is the shell's link at the top, as on every approval page.
    expect(doc.querySelector(".ap-crumbs a")?.getAttribute("href")).toBe("/approvals");
    expect(text(doc.querySelector(".ap-crumbs"))).toBe("Approvals");
    // The content is folded but whole (I-57); who decided and what a resend gets are in Details.
    const asked = doc.querySelector("details[data-heel-fold='asked']");
    expect(asked?.hasAttribute("open")).toBe(false);
    expect(JSON.parse(asked?.querySelector("pre.args")?.textContent ?? "null")).toEqual(
      request.args,
    );
    expect(text(doc.querySelector(".ap-details"))).toContain("If sent again");
  });
});
