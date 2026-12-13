import { describe, expect, it } from "vitest";
import { TAILWIND_CSS } from "../../src/web/ui/styles/tailwind.ts";
import { STYLESHEET } from "../../src/web/ui/theme.ts";

/** heel's hand-written rules: the stylesheet without the generated shadcn/ui classes. */
const OWN = STYLESHEET.replace(TAILWIND_CSS, "");

/** Every value a property is given, split into its space-separated parts. */
function values(property: string): Set<string> {
  const found = new Set<string>();
  for (const match of OWN.matchAll(new RegExp(`[;{]${property}:([^;}]*)`, "g"))) {
    for (const part of (match[1] ?? "").replace("!important", "").trim().split(/\s+/)) {
      found.add(part);
    }
  }
  return found;
}

function offScale(property: string, scale: readonly string[]): string[] {
  return [...values(property)].filter((value) => !scale.includes(value));
}

// The scale in taste/vercel (ADR 0017). A new value here is a design decision, not a tweak.
describe("the stylesheet stays on the taste's scale", () => {
  it("rounds corners by 6 on controls, 8 on panels, 12 on anything raised, or a full pill", () => {
    expect(offScale("border-radius", ["0", "2px", "6px", "8px", "12px", "999px", "50%"])).toEqual(
      [],
    );
  });

  it("sets type in eight sizes", () => {
    const rem = [...values("font-size")].filter((value) => value.endsWith("rem"));
    const scale = [
      ".6875rem",
      ".75rem",
      ".8125rem",
      ".875rem",
      "1rem",
      "1.25rem",
      "1.5rem",
      "2rem",
    ];
    expect(rem.filter((value) => !scale.includes(value))).toEqual([]);
  });

  it("uses three weights: 400 for text, 500 for labels and buttons, 600 for headings", () => {
    expect(offScale("font-weight", ["400", "500", "600"])).toEqual([]);
  });

  it("raises a panel with the one shared shadow, and nothing moves on hover", () => {
    const drops = [...OWN.matchAll(/box-shadow:([^;}]*)/g)]
      .map((match) => match[1] ?? "")
      .filter((value) => /\d+px \d+px/.test(value) && !value.includes("inset"))
      .filter((value) => !value.startsWith("0 0 0 "));
    // Everything else that floats uses var(--shadow-raised); the switch's thumb keeps its own.
    expect(drops).toEqual(["0 1px 2px rgb(0 0 0 / .25)"]);
    expect(OWN).not.toMatch(/:hover[^{}]*\{[^}]*transform:/);
  });
});
