import { describe, expect, it } from "vitest";
import { planSandbox } from "../../src/runner/plan.ts";
import { MAX_WALL_TIME_MS, SandboxSpecError } from "../../src/runner/spec.ts";

import { HOST, plan, refusal, SECCOMP, SPEC } from "./plan-helpers.ts";

describe("planSandbox refuses a spec that would weaken the sandbox", () => {
  it("I-34: a binary inside the writable work root, which the agent could swap", () => {
    expect(refusal({ binary: "/srv/agents/ci-bot/bin/gh" })).toMatch(
      /inside the writable work root/,
    );
    expect(refusal({ readOnlyPaths: ["/srv/agents/ci-bot/lib"] })).toMatch(
      /inside the writable work root/,
    );
  });

  it("I-34: prlimit, node or the relay inside the work root", () => {
    expect(() =>
      planSandbox({ ...HOST, prlimit: "/srv/agents/ci-bot/prlimit" }, SPEC, SECCOMP),
    ).toThrow(/inside the writable work root/);
    expect(() =>
      planSandbox(
        { ...HOST, relay: "/srv/agents/ci-bot/relay.ts" },
        { ...SPEC, network: { kind: "egress", allow: ["api.github.com"] } },
        SECCOMP,
        "/run/heel/e/egress.sock",
      ),
    ).toThrow(/inside the writable work root/);
  });

  it.each([
    ["a relative binary", { binary: "gh" }],
    ["a binary path with ..", { binary: "/usr/bin/../bin/gh" }],
    ["a trailing slash", { workRoot: "/srv/agents/ci-bot/" }],
  ])("a path that isn't absolute and normalized: %s", (_name, spec) => {
    expect(refusal(spec)).toMatch(/absolute, normalized path/);
  });

  it.each(["/", "/usr/local/work", "/proc/self", "/heel", "/etc", "/tmp"])(
    "a work root that overlaps a system or sandbox directory: %s",
    (workRoot) => {
      expect(refusal({ workRoot, cwd: workRoot })).toMatch(/overlaps/);
    },
  );

  it("allows a work root below /tmp, which mounts over the sandbox's own tmpfs", () => {
    expect(() => plan({ workRoot: "/tmp/work", cwd: "/tmp/work" })).not.toThrow();
  });

  it("a cwd outside the work root", () => {
    expect(refusal({ cwd: "/srv/agents/other" })).toMatch(/outside the work root/);
    expect(refusal({ cwd: "/srv/agents/ci-bot2" })).toMatch(/outside the work root/);
  });

  it.each(["/proc/1/root", "/etc/passwd", "/tmp", "/heel/run"])(
    "a read-only path heel can't mount safely: %s",
    (path) => {
      expect(refusal({ readOnlyPaths: [path] })).toMatch(/can't be mounted/);
    },
  );

  it.each([
    "PATH",
    "HOME",
    "HTTPS_PROXY",
    "no_proxy",
    "LD_PRELOAD",
    "NODE_OPTIONS",
    "BASH_FUNC_x%%",
  ])("an env name the runner owns or that loads code: %s", (name) => {
    expect(() => plan({ env: { [name]: "x" } })).toThrow(SandboxSpecError);
    expect(() => plan({ secretEnv: { [name]: "x" } })).toThrow(SandboxSpecError);
  });

  it("a variable in both env and secretEnv", () => {
    expect(refusal({ env: { GH_TOKEN: "visible" } })).toMatch(/both env and secretEnv/);
  });

  it("NUL bytes in arguments or env values", () => {
    expect(refusal({ args: ["a\0b"] })).toMatch(/NUL/);
    expect(refusal({ env: { X: "a\0b" } })).toMatch(/NUL/);
  });

  it.each(["../x", ".hidden", "a/b", "egress.sock", ""])("a bad sandbox file name: %j", (name) => {
    expect(refusal({ files: [{ name, content: "" }] })).toMatch(/bad sandbox file name/);
  });

  it("two sandbox files with the same name", () => {
    expect(
      refusal({
        files: [
          { name: "a", content: "" },
          { name: "a", content: "" },
        ],
      }),
    ).toMatch(/duplicate/);
  });

  it("egress with an empty allowlist, or an egress socket that doesn't match the network", () => {
    expect(refusal({ network: { kind: "egress", allow: [] } }, "/run/e.sock")).toMatch(
      /at least one/,
    );
    expect(refusal({ network: { kind: "egress", allow: ["a.example"] } })).toMatch(/egress socket/);
    expect(refusal({}, "/run/e.sock")).toMatch(/egress socket/);
  });

  it.each([
    { wallTimeMs: 0 },
    { memoryBytes: -1 },
    { maxProcesses: 1.5 },
    { maxOutputBytes: Number.NaN },
    { wallTimeMs: MAX_WALL_TIME_MS + 1 },
  ])("a limit that isn't a usable positive integer: %j", (limits) => {
    expect(refusal({ limits })).toMatch(/limit/);
  });
});
