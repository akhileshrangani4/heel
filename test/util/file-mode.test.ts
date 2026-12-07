import { describe, expect, it } from "vitest";
import { openToOthers } from "../../src/util/file-mode.ts";

describe("openToOthers", () => {
  it("reads group and other bits on macOS and Linux", () => {
    expect(openToOthers(0o600, "linux")).toBe(false);
    expect(openToOthers(0o640, "linux")).toBe(true);
    expect(openToOthers(0o604, "darwin")).toBe(true);
  });

  it("leaves Windows to the folder's ACL, since Node reports every file as 0o666 there", () => {
    expect(openToOthers(0o666, "win32")).toBe(false);
  });
});
