import { describe, expect, it } from "vitest";
import { newPlaceholder } from "../../src/runner/credential-auth.ts";
import { enforcementFailure } from "../../src/runner/probe.ts";
import {
  planSeatbelt,
  rewriteRunPaths,
  type SeatbeltPlanInput,
  seatbeltDirs,
} from "../../src/runner/seatbelt-plan.ts";
import { ancestors, sbplString, seatbeltProfile } from "../../src/runner/seatbelt-profile.ts";
import { type SandboxSpec, SandboxSpecError, type SeatbeltHost } from "../../src/runner/spec.ts";

const HOST: SeatbeltHost = {
  kind: "seatbelt",
  sandboxExec: "/usr/bin/sandbox-exec",
  node: "/opt/node/bin/node",
  protect: ["/Users/me/.heel"],
};
const SPEC: SandboxSpec = {
  binary: "/opt/homebrew/bin/gh",
  args: ["pr", "view", "12"],
  workRoot: "/Users/me/code",
  cwd: "/Users/me/code/web",
};
const DIRS = seatbeltDirs("/private/var/folders/xy/T/heel-sandbox-abc");
const INPUT: SeatbeltPlanInput = {
  dirs: DIRS,
  realPath: (path) => path.replace("/opt/homebrew/bin/gh", "/opt/homebrew/Cellar/gh/2.1/bin/gh"),
};

function plan(spec: Partial<SandboxSpec> = {}, input: Partial<SeatbeltPlanInput> = {}) {
  return planSeatbelt(HOST, { ...SPEC, ...spec }, { ...INPUT, ...input });
}

/** The profile's rules, one per line, for matching. */
function rules(profile: string): string[] {
  return profile.trim().split("\n");
}

describe("planSeatbelt", () => {
  it("runs the binary through sandbox-exec with a profile file in the run's directory, never a shell", () => {
    const p = plan();
    expect(p.argv).toEqual([
      "-f",
      `${DIRS.root}/profile.sb`,
      "/opt/homebrew/bin/gh",
      "pr",
      "view",
      "12",
    ]);
    expect(p.profilePath).toBe(`${DIRS.root}/profile.sb`);
  });

  it("denies by default and grants the binary at its path and its real path", () => {
    const lines = rules(plan().profile);
    expect(lines.slice(0, 3)).toEqual([
      "(version 1)",
      "(deny default)",
      "(deny file-read* (with errno 2))",
    ]);
    const reads = lines.find((line) => line.startsWith('(allow file-read* (subpath "/usr")'));
    expect(reads).toContain('(literal "/opt/homebrew/bin/gh")');
    expect(reads).toContain('(literal "/opt/homebrew/Cellar/gh/2.1/bin/gh")');
    expect(reads).toContain(`(subpath "${DIRS.run}")`);
  });

  it("I-77: denies heel's home after every grant, and grants the work root after that", () => {
    const lines = rules(plan().profile);
    const deny = lines.findIndex((line) => line.startsWith("(deny file-read* file-write*"));
    expect(lines[deny]).toBe(
      '(deny file-read* file-write* (subpath "/Users/me/.heel") (with errno 2))',
    );
    // Nothing but the work root (and the way to it) is granted after the deny.
    expect(lines.slice(deny + 1)).toEqual([
      '(allow file-read-metadata (literal "/Users/me") (literal "/Users") (literal "/"))',
      '(allow file-read* file-write* (subpath "/Users/me/code"))',
    ]);
  });

  it("I-77: refuses a work root, read-only path or library that would cover heel's home", () => {
    expect(() => plan({ workRoot: "/Users/me", cwd: "/Users/me" })).toThrow(SandboxSpecError);
    expect(() => plan({ workRoot: "/srv/w", cwd: "/srv/w", readOnlyPaths: ["/Users/me"] })).toThrow(
      /expose heel's own files/,
    );
    expect(() => plan({}, { libraryTrees: ["/Users"] })).toThrow(SandboxSpecError);
  });

  it("I-77: with egress, allows exactly one TCP target: the proxy's loopback port", () => {
    const egress = plan(
      { network: { kind: "egress", allow: ["api.github.com"] } },
      { proxyPort: 61234 },
    );
    const network = rules(egress.profile).filter((line) => line.includes("network"));
    expect(network).toEqual(['(allow network-outbound (remote ip "localhost:61234"))']);
    expect(egress.env["HTTPS_PROXY"]).toBe("http://127.0.0.1:61234");
    expect(egress.env["NODE_USE_ENV_PROXY"]).toBe("1");
    expect(rules(plan().profile).filter((line) => line.includes("network"))).toEqual([]);
  });

  it("needs a proxy port exactly when the network is egress, and a CA exactly with credential hosts", () => {
    expect(() => plan({}, { proxyPort: 1 })).toThrow(SandboxSpecError);
    expect(() => plan({ network: { kind: "egress", allow: ["api.github.com"] } })).toThrow(
      SandboxSpecError,
    );
    expect(() =>
      plan(
        { network: { kind: "egress", allow: ["api.github.com"] } },
        { proxyPort: 1, trust: "x" },
      ),
    ).toThrow(/CA bundle/);
  });

  it("gives the program a private HOME and TMPDIR, and points the CA variables at the run's bundle", () => {
    const placeholder = newPlaceholder();
    const p = plan(
      {
        env: { GH_TOKEN: placeholder },
        network: {
          kind: "egress",
          allow: ["api.github.com"],
          inject: {
            hosts: ["api.github.com"],
            auth: { type: "authorization", schemes: ["token"] },
            placeholder,
            credential: async () => "real",
          },
        },
      },
      { proxyPort: 40000, trust: "PEM" },
    );
    expect(p.env["HOME"]).toBe(DIRS.home);
    expect(p.env["TMPDIR"]).toBe(DIRS.tmp);
    expect(p.env["SSL_CERT_FILE"]).toBe(`${DIRS.run}/ca.pem`);
    expect(p.env["GH_TOKEN"]).toBe(placeholder);
    expect(p.files).toEqual([{ path: `${DIRS.run}/ca.pem`, data: Buffer.from("PEM") }]);
    const writes = rules(p.profile).find((line) =>
      line.startsWith("(allow file-read* file-write* (subpath"),
    );
    expect(writes).toBe(
      `(allow file-read* file-write* (subpath "${DIRS.home}") (subpath "${DIRS.tmp}"))`,
    );
  });

  it("rewrites /heel/run/ in plain variables and text files, never in the values it scrubs", () => {
    const p = plan({
      env: { NPM_CONFIG_USERCONFIG: "/heel/run/npmrc" },
      secrets: ["/heel/run/not-a-path"],
      files: [{ name: "npmrc", content: "cafile=/heel/run/ca.pem\n" }],
    });
    expect(p.env["NPM_CONFIG_USERCONFIG"]).toBe(`${DIRS.run}/npmrc`);
    expect(Buffer.from(p.files[0]?.data ?? []).toString()).toBe(`cafile=${DIRS.run}/ca.pem\n`);
    expect(p.secrets).toEqual(["/heel/run/not-a-path"]);
  });

  it("I-34: refuses credential variables, which any process of heel's user could read on macOS", () => {
    expect(() => plan({ secretEnv: { GH_TOKEN: "ghp_x" } })).toThrow(/name the credential hosts/);
  });

  it("keeps the spec checks bwrap has: a binary in the work root is refused", () => {
    expect(() => plan({ binary: "/Users/me/code/gh" })).toThrow(/inside the writable work root/);
  });
});

describe("seatbeltProfile", () => {
  it("escapes quotes and backslashes in paths, and refuses control characters", () => {
    expect(sbplString('/a "b"\\c')).toBe('"/a \\"b\\"\\\\c"');
    expect(() => sbplString("/a\nb")).toThrow(SandboxSpecError);
    const profile = seatbeltProfile({
      readTrees: ['/odd "dir"'],
      readFiles: [],
      writeTrees: [],
      workRoot: "/w",
      protect: [],
    });
    expect(profile).toContain('(subpath "/odd \\"dir\\"")');
    expect(() =>
      seatbeltProfile({
        readTrees: ["rel"],
        readFiles: [],
        writeTrees: [],
        workRoot: "/w",
        protect: [],
      }),
    ).toThrow(SandboxSpecError);
  });

  it("refuses a proxy port that isn't one", () => {
    const input = { readTrees: [], readFiles: [], writeTrees: [], workRoot: "/w", protect: [] };
    expect(() => seatbeltProfile({ ...input, proxyPort: 0 })).toThrow(SandboxSpecError);
    expect(() => seatbeltProfile({ ...input, proxyPort: 70000 })).toThrow(SandboxSpecError);
  });

  it("lists the directories above a path", () => {
    expect(ancestors("/Users/me/code")).toEqual(["/Users/me", "/Users", "/"]);
    expect(ancestors("/")).toEqual([]);
  });
});

describe("rewriteRunPaths", () => {
  it("points every /heel/run/ reference at the run's directory", () => {
    expect(rewriteRunPaths("a=/heel/run/x b=/heel/run/y /heel/runner", "/r")).toBe(
      "a=/r/x b=/r/y /heel/runner",
    );
  });
});

describe("enforcementFailure", () => {
  it("I-77: passes only when the canary read failed and printed nothing", () => {
    expect(enforcementFailure({ kind: "exited", code: 1 }, "")).toBeUndefined();
    expect(enforcementFailure({ kind: "exited", code: 0 }, "heel probe\n")).toMatchObject({
      ok: false,
      code: "sandbox_not_enforced",
    });
    expect(enforcementFailure({ kind: "exited", code: 1 }, "heel probe\n")).toMatchObject({
      code: "sandbox_not_enforced",
    });
    expect(enforcementFailure({ kind: "limit", limit: "time" }, "")).toMatchObject({
      code: "sandbox_not_enforced",
    });
  });
});
