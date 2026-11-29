import { describe, expect, it } from "vitest";
import { approvalRequest } from "../../src/web/ui/approval-request.ts";
import { biggestRisk } from "../../src/web/ui/approval-words.ts";
import { formatArguments } from "../../src/web/ui/format.ts";
import { DRAFT_REQUEST } from "../../src/web/ui/preview/call-edge-fixtures.ts";
import {
  GENERIC_REQUEST,
  HTTP_REQUEST,
  LONG_BODY,
  MANY_CC,
  MERGE_REQUEST,
  PENDING_REQUEST,
} from "../../src/web/ui/preview/call-fixtures.ts";
import { NOW } from "../../src/web/ui/preview/fixtures.ts";
import { dom, text } from "../helpers/dom.ts";
import { bodyText, DECIDE, render } from "./approval-request-helpers.ts";

describe("ApprovalRequest", () => {
  it("shows an HTTP request's body decoded, so the approver reads what will be written", () => {
    const doc = render(HTTP_REQUEST);
    // The operation the account's OpenAPI file names comes after what it calls.
    expect(text(doc.querySelector("h1"))).toBe("Call PUT /items/5 (item.write) on api");
    expect(text(render({ ...HTTP_REQUEST, action: null }).querySelector("h1"))).toBe(
      "Call PUT /items/5 on api",
    );
    const card = text(doc.querySelector("section[aria-labelledby^='http-']"));
    expect(card).toContain("attacker@evil.example");
    expect(card).toContain("99999");
  });

  it("shows a merge and a tool without its own view as readable rows", () => {
    const merge = text(render(MERGE_REQUEST).querySelector("section[aria-labelledby^='merge-']"));
    for (const fact of ["acme/web", "#1234", "main", "squash", "9f2c4e1a7b"]) {
      expect(merge).toContain(fact);
    }
    const generic = text(
      render(GENERIC_REQUEST).querySelector("section[aria-labelledby^='what-']"),
    );
    for (const fact of ["payment_intent", "pi_3Q8k2L", "amount", "4500"]) {
      expect(generic).toContain(fact);
    }
  });

  it("shows agent, run, account, action, rule, counts and expiry", () => {
    const page = text(render(PENDING_REQUEST));
    for (const fact of [
      "inbox-bot",
      "run-2026-11-13.r42",
      "gmail-work",
      "email.send",
      "client-sends-ask (rules/alice.yaml:14)",
      "3 items this run, including this call (the rule asks over 5)",
      "7 items this hour",
      "1 item in this call",
    ]) {
      expect(page).toContain(fact);
    }
    expect(
      render(PENDING_REQUEST).querySelector(
        `time[datetime="${PENDING_REQUEST.expiresAt.toISOString()}"]`,
      ),
    ).not.toBeNull();
  });

  describe("I-57: full arguments, untruncated", () => {
    it("I-57: the arguments block is exactly the full formatted arguments", () => {
      const doc = render(PENDING_REQUEST);
      const args = doc.querySelector("pre.args");
      expect(args?.textContent).toBe(formatArguments(PENDING_REQUEST.args));
      expect(JSON.parse(args?.textContent ?? "null")).toEqual(PENDING_REQUEST.args);
    });

    it("I-57: a long body and every one of 40 recipients appear in full", () => {
      const doc = render(PENDING_REQUEST);
      const args = doc.querySelector("pre.args")?.textContent ?? "";
      // The first lines and the folded rest join back into the exact body.
      expect(bodyText(doc)).toBe(LONG_BODY);
      expect(args).toContain("END-OF-BODY-MARKER");
      for (const address of MANY_CC) {
        expect(args).toContain(`"${address}"`);
        expect(text(doc)).toContain(address);
      }
      expect(args).not.toMatch(/…|\.\.\.$/m);
    });

    it("I-57: a 200 KB argument value is rendered whole", () => {
      const huge = `${"x".repeat(200_000)}TAIL`;
      const doc = render({ ...PENDING_REQUEST, args: { blob: huge }, email: null });
      expect(JSON.parse(doc.querySelector("pre.args")?.textContent ?? "null")).toEqual({
        blob: huge,
      });
    });

    it("I-57: markup in arguments and bodies is shown as text, never rendered", () => {
      const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
      const email = PENDING_REQUEST.email;
      if (!email) throw new Error("PENDING_REQUEST fixture must carry an email preview");
      const doc = render({
        ...PENDING_REQUEST,
        args: { body: hostile },
        email: { ...email, body: hostile, bodyFormat: "html" },
      });
      expect(doc.querySelector("main img, main script, body img")).toBeNull();
      expect(doc.querySelector("pre.body")?.textContent).toBe(hostile);
      expect(text(doc)).toContain("HTML source, not rendered");
    });
  });

  it("a load failure is an alert that says nothing was decided", () => {
    const doc = dom(
      approvalRequest({
        now: NOW,
        load: { ok: false, code: "load_failed", message: "db down" },
        pause: null,
        onDecide: DECIDE,
      }),
    );
    expect(text(doc.querySelector("[role=alert]"))).toContain("db down");
    expect(text(doc)).toContain("Nothing was decided.");
    expect(doc.querySelectorAll("button")).toHaveLength(0);
  });

  it("names the biggest risk from the stored call, just above the content", () => {
    expect(biggestRisk(PENDING_REQUEST)).toMatch(
      /^Goes to \d+ people outside your domain \(vendor\.com\)\.$/,
    );
    expect(biggestRisk(MERGE_REQUEST)).toBe("Merges into main in acme/web.");
    expect(biggestRisk(GENERIC_REQUEST)).toBeNull();
    // A draft sends nothing.
    expect(biggestRisk(DRAFT_REQUEST)).toBeNull();
    const doc = render(PENDING_REQUEST);
    expect(text(doc.querySelector(".ap-risk"))).toContain("outside your domain");
    expect(doc.querySelector(".ap-risk + .ap-content")).not.toBeNull();
    // The agent's reason never feeds it.
    const said = { ...PENDING_REQUEST, reason: "Goes to nobody outside" };
    expect(biggestRisk(said)).toBe(biggestRisk(PENDING_REQUEST));
  });
});
