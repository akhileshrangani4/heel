import { describe, expect, it } from "vitest";
import { passkeyWords } from "../../src/cli/commands/status.ts";

describe("heel status passkeys", () => {
  it("counts the passkeys that work here, and says how many an address move retired", () => {
    expect(passkeyWords({ passkeys: 1, retiredPasskeys: 0 })).toBe("1");
    expect(passkeyWords({ passkeys: 1, retiredPasskeys: 1 })).toBe("1 (1 retired)");
    expect(passkeyWords({ passkeys: 0, retiredPasskeys: 2 })).toBe("0 (2 retired)");
    // An older heel answers without retiredPasskeys.
    expect(passkeyWords({ passkeys: 3 })).toBe("3");
    expect(passkeyWords({})).toBe("?");
  });
});
