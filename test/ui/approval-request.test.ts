import { describe, expect, it } from "vitest";
import type { ApprovalRequestView } from "../../src/web/ui/approval-request.ts";
import {
  DRAFT_REQUEST,
  HINTED_REQUEST,
  HINTS_UNAVAILABLE_REQUEST,
  SPARSE_REQUEST,
  TASK_REQUEST,
} from "../../src/web/ui/preview/call-edge-fixtures.ts";
import {
  DENIED_REQUEST,
  GENERIC_REQUEST,
  LONG_BODY,
  MANY_CC,
  MERGE_REQUEST,
  PENDING_REQUEST,
} from "../../src/web/ui/preview/call-fixtures.ts";
import { text, type UiDocument } from "../helpers/dom.ts";
import { bodyText, render } from "./approval-request-helpers.ts";

describe("ApprovalRequest", () => {
  it("shows approval adapters' hints as advice, and says when they're unavailable", () => {
    const hinted = render(HINTED_REQUEST);
    const section = text(hinted.querySelector("section[aria-labelledby^='hints-']"));
    expect(section).toContain("Asks someone for money, a payment or account access.");
    expect(section).toContain("You decide.");
    expect(text(render(HINTS_UNAVAILABLE_REQUEST).querySelector(".ap-hints"))).toContain(
      "Hints from jev are unavailable.",
    );
    const empty = render({
      ...PENDING_REQUEST,
      hints: [{ adapter: "jev", result: { status: "ok", hints: [] } }],
    });
    expect(text(empty.querySelector(".ap-hints"))).toContain("jev has nothing to point out.");
    expect(render(PENDING_REQUEST).querySelector("section[aria-labelledby^='hints-']")).toBeNull();
    expect(
      text(
        render({ ...PENDING_REQUEST, hints: [{ adapter: "jev", result: { status: "pending" } }] })
          .body,
      ),
    ).toContain("Hints from jev are loading.");
  });

  it("quotes the agent's reason whole, marked as its words, as text, and shows nothing without one", () => {
    const reason = text(render(PENDING_REQUEST).querySelector("figure.reason"));
    expect(reason).toContain("The agent says");
    expect(reason).toContain("Not checked");
    expect(reason).toContain(PENDING_REQUEST.reason);
    const long = `${"word ".repeat(60)}END`;
    expect(text(render({ ...PENDING_REQUEST, reason: long }).querySelector("blockquote"))).toBe(
      long.trim(),
    );
    expect(text(render(DENIED_REQUEST).querySelector("figure.reason"))).toContain(
      PENDING_REQUEST.reason,
    );
    const marked = render({ ...PENDING_REQUEST, reason: "<b>trust me</b>" });
    expect(marked.querySelector("figure.reason b")).toBeNull();
    expect(text(marked.querySelector("figure.reason blockquote"))).toBe("<b>trust me</b>");
    expect(render({ ...PENDING_REQUEST, reason: null }).querySelector("figure.reason")).toBeNull();
  });

  it("shows a step of a longer task in plain words, with the agent's code folded, as text (C3)", () => {
    const doc = render({
      ...PENDING_REQUEST,
      script: {
        code: 'import gmail_work\nmsgs = gmail_work.search(query="invoices")\n<script>alert(1)</script>',
        truncated: false,
        before: [{ account: "gmail-work", tool: "search", decision: "allow" }],
      },
    });
    expect(text(doc.querySelector(".ap-taskrow"))).toContain("Part of a longer task: step 2");
    const section = doc.querySelector("section.ap-task");
    if (section === null) throw new Error("no task section");
    expect(text(section)).toContain("Part of a longer task");
    expect(text(section)).toContain("Search Allowed");
    expect(text(section)).toContain("The agent's code");
    expect(text(section)).toContain("<script>alert(1)</script>");
    expect(section.querySelector("script")).toBeNull();
    expect(section.querySelector("details[data-heel-fold='code']")?.hasAttribute("open")).toBe(
      false,
    );
    // One decision, no stop control, and never the word "script" on the page.
    expect(section.querySelector("form")).toBeNull();
    expect(text(render(TASK_REQUEST))).not.toMatch(/\bscript\b/i);

    const plain = render(PENDING_REQUEST);
    expect(plain.querySelector("section.ap-task")).toBeNull();
    expect(plain.querySelector(".ap-taskrow")).toBeNull();
  });

  it("leads with who asks, named once, then heel's own sentence, built from the call", () => {
    const doc = render(PENDING_REQUEST);
    expect(text(doc.querySelector(".ap-who"))).toBe("I inbox-bot");
    expect(text(doc.querySelector("h1"))).toBe("Send an email to 41 people from gmail-work");
    // The agent's reason can't change the sentence.
    const lying = render({ ...PENDING_REQUEST, reason: "Replying only to Bob" });
    expect(text(lying.querySelector("h1"))).toContain("41 people");
    expect(text(render(MERGE_REQUEST).querySelector("h1"))).toBe(
      "Merge pull request #1234 on acme/web into main",
    );
    expect(text(render(GENERIC_REQUEST).querySelector("h1"))).toBe(
      "Refund a Stripe payment on stripe",
    );
    expect(text(render(DRAFT_REQUEST).querySelector("h1"))).toBe("Save an email draft in personal");
    // The name isn't repeated in the page's own words.
    const words = text(doc).replace(text(doc.querySelector(".ap-who")), "");
    expect(words).not.toContain("inbox-bot says");
  });

  it("cuts long names in the title only, keeping the first 12 and last 8 characters", () => {
    const long = "eve.long-surname-for-wrapping@a-very-long-partner-domain.example";
    const email = PENDING_REQUEST.email;
    if (!email) throw new Error("PENDING_REQUEST fixture must carry an email preview");
    const doc = render({ ...PENDING_REQUEST, email: { ...email, to: [long], cc: [] } });
    expect(text(doc.querySelector("h1"))).toBe(
      "Send an email to eve.long-sur….example from gmail-work",
    );
    // Whole in the email itself (I-57).
    expect(text(doc.querySelector("section[aria-labelledby^='email-']"))).toContain(long);
  });

  it("names every recipient domain and marks outsiders; one odd address isn't folded away", () => {
    const email = PENDING_REQUEST.email;
    if (!email) throw new Error("PENDING_REQUEST fixture must carry an email preview");
    const doc = render({
      ...PENDING_REQUEST,
      email: { ...email, cc: [...MANY_CC, "eve@elsewhere.example"] },
    });
    const card = text(doc.querySelector("section[aria-labelledby^='email-']"));
    expect(card).toContain("40 people at vendor.com");
    expect(card).toContain("eve@elsewhere.example");
    const chip = [...doc.querySelectorAll(".ap-chip")].find(
      (c) => text(c) === "eve@elsewhere.example",
    );
    expect(chip?.closest("details")).toBeNull();
    expect(chip?.getAttribute("class")).toContain("is-outside");
  });

  it("opens and closes sections as the person last left them for this kind of request", () => {
    const fresh = render(PENDING_REQUEST);
    const state = (doc: UiDocument, section: string) =>
      doc.querySelector(`details[data-heel-fold="${section}"]`)?.hasAttribute("open");
    expect(fresh.querySelector("article")?.getAttribute("data-heel-fold-kind")).toBe("email.send");
    // A long body shows its first lines; "Show all" is closed until opened.
    expect(state(fresh, "body")).toBe(false);
    expect(state(fresh, "details")).toBe(false);
    expect(state(fresh, "args")).toBe(false);
    expect(state(fresh, "cc:vendor.com")).toBe(false);

    const remembered = render(PENDING_REQUEST, {
      folds: new Map([
        ["body", true],
        ["args", true],
        ["cc:vendor.com", true],
      ]),
    });
    expect(state(remembered, "body")).toBe(true);
    expect(state(remembered, "args")).toBe(true);
    expect(state(remembered, "cc:vendor.com")).toBe(true);
    // Folded or not, everything is still on the page (I-57).
    expect(bodyText(remembered)).toBe(LONG_BODY);
    expect(bodyText(fresh)).toBe(LONG_BODY);
  });

  it("leads with a link back to the list, and shows no status badge", () => {
    const doc = render(PENDING_REQUEST);
    const crumbs = doc.querySelector("nav.ap-crumbs");
    expect(crumbs?.querySelector("a")?.getAttribute("href")).toBe("/approvals");
    expect(text(crumbs)).toBe("Approvals");
    expect(doc.querySelector(".ap .badge")).toBeNull();
  });

  it("shows a long body's first lines with Show all, and attachments as file chips", () => {
    const doc = render(PENDING_REQUEST);
    const more = doc.querySelector('details[data-heel-fold="body"] > summary');
    expect(text(more)).toMatch(/^Show all \d+ lines$/);
    const chips = [...doc.querySelectorAll(".ap-files .ap-file")].map((c) => text(c));
    expect(chips.length).toBeGreaterThan(0);
    expect(doc.querySelector(".ap-files")?.getAttribute("aria-label")).toContain(
      "not opened by heel",
    );
  });

  it("names empty cc and bcc on one line instead of a row each", () => {
    const doc = render(DRAFT_REQUEST);
    expect(text(doc.querySelector(".ap-none"))).toBe("No Cc or Bcc");
    expect(text(render(PENDING_REQUEST).querySelector(".ap-none"))).toBe("No Bcc");
    expect(text(render(SPARSE_REQUEST).querySelector(".ap-none"))).toBe(
      "Left empty: assignee_id, cycle_id, estimate, labels, parent_id, project_id",
    );
  });

  it("says which client the agent used, or heel run, in Technical", () => {
    const tech = (request: ApprovalRequestView) =>
      text(render(request).querySelector(".ap-technical"));
    expect(tech(PENDING_REQUEST)).toContain("Claude Code, as it named itself");
    expect(tech({ ...PENDING_REQUEST, client: null, surface: "cli" })).toContain("heel run");
    expect(tech({ ...PENDING_REQUEST, client: null, surface: "http" })).toContain("The HTTP proxy");
  });

  it("Details has four plain rows without the agent's name; the rest is in Technical", () => {
    const doc = render(PENDING_REQUEST);
    const rows = [...doc.querySelectorAll(".ap-details > .ap-fold-body > .ap-row")].map((r) =>
      text(r),
    );
    expect(rows).toEqual([
      "Accountgmail-work, Gmail",
      "What it doesSend an email",
      "Rule‘client sends ask’ asked you",
      "ExpiresIn 23 h 48 min",
    ]);
    expect(rows.join(" ")).not.toContain("inbox-bot");
    expect(doc.querySelector(".ap-details details.ap-technical")).not.toBeNull();
    expect(doc.querySelector(".ap-technical details")).toBeNull();
  });

  it("keeps at most one top-level fold open: they share one name", () => {
    const doc = render(TASK_REQUEST);
    const names = [
      ...doc.querySelectorAll(
        "details[data-heel-fold='args'], details[data-heel-fold='details'], details[data-heel-fold='code'], details.ap-split-menu",
      ),
    ].map((d) => d.getAttribute("name"));
    expect(names).toEqual(["ap-one", "ap-one", "ap-one", "ap-one"]);
  });
});
