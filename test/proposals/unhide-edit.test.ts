import { describe, expect, it } from "vitest";
import { applyEdit, rulesProblems } from "../../src/proposals/edit.ts";

/** "Unhide this sender" as a rules edit: `{ from }` added to the entry's `except`. */

function unhide(text: string, from: string, index = 0): string {
  const after = applyEdit(text, { kind: "unhide", index, from });
  if (!after.ok) throw new Error(after.message);
  expect(rulesProblems(after.text, "rules/owner.yaml")).toBeNull();
  return after.text;
}

const BLOCK = `# mine
hide:
  - email:
      looks_like: [password_reset]
`;

describe("unhide edit", () => {
  it("adds except to an entry that has none, keeping comments", () => {
    const text = unhide(BLOCK, "receipts@apple.example");
    expect(text).toContain("# mine");
    expect(text).toMatch(/except:\n\s+- from: receipts@apple.example/);
  });

  it("appends to an existing except, once", () => {
    const once = unhide(BLOCK, "a@x.example");
    const twice = unhide(once, "b@x.example");
    expect(twice).toMatch(/- from: a@x.example\n\s+- from: b@x.example/);
    expect(unhide(twice, "a@x.example")).toBe(twice);
  });

  it("refuses an index that isn't a hide entry", () => {
    expect(applyEdit(BLOCK, { kind: "unhide", index: 3, from: "a@x.example" })).toMatchObject({
      ok: false,
      code: "rule_gone",
    });
  });
});
