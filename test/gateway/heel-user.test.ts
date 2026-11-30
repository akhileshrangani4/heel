import { describe, expect, it } from "vitest";
import { accessFix, isAccessError, MAC_ACCESS_DOCS } from "../../src/gateway/heel-user.ts";

const errno = (code: string) => Object.assign(new Error(code), { code });

describe("heel's user and the folders it can't open", () => {
  it("reads EACCES and EPERM as a folder heel's user can't open, and nothing else", () => {
    expect(isAccessError(errno("EACCES"))).toBe(true);
    expect(isAccessError(errno("EPERM"))).toBe(true);
    expect(isAccessError(errno("ENOENT"))).toBe(false);
    expect(isAccessError(errno("ENOTDIR"))).toBe(false);
    expect(isAccessError("EACCES")).toBe(false);
  });

  it("points a Mac's owner to the steps for its own user, and others to granting access", () => {
    expect(accessFix("darwin")).toContain(MAC_ACCESS_DOCS);
    expect(accessFix("linux")).toBe(
      "Give heel's user read access to it, and write access for commands that write.",
    );
  });
});
