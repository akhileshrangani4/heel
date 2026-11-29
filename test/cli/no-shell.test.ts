import { describe, expect, it } from "vitest";
import { normalizeCliArgv } from "../../src/definitions/cli/index.ts";

describe("I-30: no shell", () => {
  it("I-30: `sh -c 'gh auth token'` is the command sh, never the gh call inside it", () => {
    for (const shell of ["sh", "bash", "/bin/sh"]) {
      const wrapped = normalizeCliArgv([shell, "-c", "gh auth token"]);
      expect(wrapped.cli).toEqual({
        command: shell,
        flags: {},
        argv: [shell, "-c", "gh auth token"],
      });
      expect(wrapped.action).toBeUndefined();
      expect(wrapped.kind).toBeUndefined();
      expect(wrapped.refusals).toEqual([]);
    }
  });

  it("I-30: a command name is matched whole, never split on spaces", () => {
    const joined = normalizeCliArgv(["gh auth token"]);
    expect(joined.cli.command).toBe("gh auth token");
    expect(joined.refusals).toEqual([]);
    expect(joined.action).toBeUndefined();
  });
});
