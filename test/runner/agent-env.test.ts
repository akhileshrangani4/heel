import { describe, expect, it } from "vitest";
import { sandboxEnv } from "../../src/runner/env.ts";
import { planSeatbelt, seatbeltDirs } from "../../src/runner/seatbelt-plan.ts";
import type { SandboxSpec, SeatbeltHost } from "../../src/runner/spec.ts";

/** An agent's HEEL_TOKEN in heel's own environment (heel started from a Claude Code shell) stays there. */

const HOST: SeatbeltHost = {
  kind: "seatbelt",
  sandboxExec: "/usr/bin/sandbox-exec",
  node: "/opt/node/bin/node",
  protect: [],
};
const SPEC: SandboxSpec = {
  binary: "/usr/bin/true",
  args: [],
  workRoot: "/Users/me/code",
  cwd: "/Users/me/code",
  env: { GH_PROMPT_DISABLED: "1" },
};
const AGENT_TOKEN = "heel_agentTokenInHeelsEnvironment";

describe("a sandboxed program's environment", () => {
  it("I-80: is its spec's, never heel's, on both backends, so an agent's HEEL_TOKEN stays out", () => {
    process.env["HEEL_TOKEN"] = AGENT_TOKEN;
    process.env["HEEL_URL"] = "http://127.0.0.1:7300";
    try {
      const seatbelt = planSeatbelt(HOST, SPEC, {
        dirs: seatbeltDirs("/private/var/folders/xy/T/heel-sandbox-abc"),
        realPath: (path) => path,
      }).env;
      for (const env of [seatbelt, sandboxEnv(SPEC, true)]) {
        expect(env["GH_PROMPT_DISABLED"]).toBe("1");
        expect(Object.keys(env)).not.toContain("HEEL_TOKEN");
        expect(Object.keys(env)).not.toContain("HEEL_URL");
        expect(JSON.stringify(env)).not.toContain(AGENT_TOKEN);
      }
    } finally {
      delete process.env["HEEL_TOKEN"];
      delete process.env["HEEL_URL"];
    }
  });
});
