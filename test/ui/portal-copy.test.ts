import LogoutSquare01Icon from "@hugeicons/core-free-icons/LogoutSquare01Icon";
import MoreHorizontalCircle02Icon from "@hugeicons/core-free-icons/MoreHorizontalCircle02Icon";
import { describe, expect, it } from "vitest";
import { html } from "../../src/web/ui/html.ts";
import { page } from "../../src/web/ui/layout.ts";
import { findStory, renderStory } from "../../src/web/ui/preview/stories.ts";
import { accessibleName, dom, text } from "../helpers/dom.ts";

function preview(component: string, state: string) {
  const story = findStory(component, state);
  if (!story) throw new Error(`Missing story: ${component}/${state}`);
  return dom(renderStory(story, "light"));
}

describe("account and navigation", () => {
  it("shows Alice and her role on both menus, without renaming her account", () => {
    const doc = preview("people", "member");
    expect(text(doc.querySelector(".account"))).toBe("Alice · Member");
    expect(text(doc.querySelector(".nav-more-who"))).toBe("Alice · Member");
    const signOut = [
      ...doc.querySelectorAll('.site nav form[method="post"][action="/sign-out"] button'),
    ];
    expect(signOut.map((button) => accessibleName(button, doc))).toEqual(["Sign out", "Sign out"]);
    expect(text(doc.querySelector(".person-role .badge"))).toBe("Member");
    expect(text(doc.querySelector(".person-name .mono"))).toBe("alice");
    expect(doc.querySelector('.person input[name="name"]')?.getAttribute("value")).toBe("alice");
  });

  it.each(["iVan", "AJ", "de Silva", "alice.s", "alice_2", "alice-b", "alice@example.com"])(
    "keeps the spelling of %s in both menus",
    (name) => {
      const viewer = { name, role: "admin" as const, csrfToken: "test" };
      const doc = dom(page({ title: "Home", viewer, body: html`` }));
      expect(text(doc.querySelector(".who"))).toBe(`${name} · Admin`);
      expect(text(doc.querySelector(".nav-more-who"))).toBe(`${name} · Admin`);
    },
  );

  it("gives each destination a distinct decorative icon and shares it under More", () => {
    const doc = preview("people", "member");
    const links = [...doc.querySelectorAll(".site nav li > a")];
    const icons = links.map((link) =>
      link.querySelector('svg[aria-hidden="true"] path')?.getAttribute("d"),
    );
    expect(icons.every(Boolean)).toBe(true);
    expect(new Set(icons).size).toBe(6);
    for (const link of doc.querySelectorAll(".nav-more-panel a")) {
      const wide = links.find((a) => a.getAttribute("href") === link.getAttribute("href"));
      expect(text(link)).toBe(text(wide ?? null));
      expect(link.querySelector("svg")?.outerHTML).toBe(wide?.querySelector("svg")?.outerHTML);
    }
    expect(text(doc.querySelector('.nav-more summary[aria-current="page"]'))).toBe("More");
    expect(text(doc.querySelector('.nav-more-panel a[aria-current="page"]'))).toBe("Settings");
  });

  it("renders the complete Hugeicons strokes for More and both Sign out buttons", () => {
    const doc = preview("people", "member");
    for (const [selector, icon, count] of [
      [".nav-more summary", MoreHorizontalCircle02Icon, 1],
      [".site .sign-out", LogoutSquare01Icon, 2],
    ] as const) {
      const symbols = doc.querySelectorAll(`${selector} svg.nav-icon[aria-hidden="true"]`);
      expect(symbols).toHaveLength(count);
      for (const svg of symbols) {
        expect(svg.getAttribute("stroke")).toBe("currentColor");
        expect(svg.getAttribute("fill")).toBe("none");
        const paths = [...svg.querySelectorAll("path")].map((p) => [
          p.getAttribute("d"),
          p.getAttribute("stroke-width"),
        ]);
        expect(paths).toEqual(icon.map(([, { d, strokeWidth }]) => [d, strokeWidth]));
      }
    }
  });
});

it("uses sentence case for decisions but keeps filter and rule values literal", () => {
  const activity = preview("activity", "busy");
  expect(text(activity.querySelector('.act-option input[value="would_deny"] + span'))).toBe(
    "Would deny",
  );
  expect(text(activity.querySelector(".act-kind .badge"))).toBe("Allowed");
  expect(text(activity.querySelector(".act-chip"))).toBe("email.label");
  const rules = preview("rules", "loaded");
  expect(text(rules.querySelector('select[name="then"] option[value="ask"]'))).toBe("Asks");
  expect(text(rules.querySelector(".rule-name"))).toBe("reads");
});
