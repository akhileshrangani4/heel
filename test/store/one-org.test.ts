import { describe, expect, it } from "vitest";
import { ensureInstall } from "../../src/store/install.ts";
import { addOtherOrg, reopen, testStore } from "../helpers/store.ts";

// Rules files and other per-owner state are keyed by owner name, which is
// unique only within an org. That is safe because an install serves one org.
describe("one org per install", () => {
  it("returns the same org on every boot", () => {
    const t = testStore();
    const again = reopen(t);
    expect(ensureInstall(again.db, new Date())).toEqual({ orgId: t.orgId });
  });

  it("refuses to boot on a database that holds a second org", () => {
    const t = testStore();
    addOtherOrg(t.db);
    expect(() => ensureInstall(t.db, new Date())).toThrow(
      "this database holds more than one org; heel v0.1 serves exactly one",
    );
  });
});
