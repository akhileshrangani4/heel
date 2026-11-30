import { describe, expect, it } from "vitest";
import { newPlaceholder } from "../../src/runner/credential-auth.ts";
import { enforcementFailure } from "../../src/runner/probe.ts";
import {
  planSeatbelt,
  rewriteRunPaths,
  type SeatbeltPlanInput,
  seatbeltDirs,
} from "../../src/runner/seatbelt-plan.ts";
import {
  ancestors,
  sbplString,
  seatbeltProfile,
  splitProtect,
} from "../../src/runner/seatbelt-profile.ts";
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

const EGRESS = { network: { kind: "egress", allow: ["api.github.com"] } } as const;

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
    expect(lines.find((line) => line.startsWith("(allow file-read*"))).toContain(
      '(subpath "/usr")',
    );
    const reads = lines.find((line) => line.includes('(literal "/opt/homebrew/bin/gh")'));
    expect(reads).toMatch(/^\(allow file-read\* /);
    expect(reads).toContain('(literal "/opt/homebrew/Cellar/gh/2.1/bin/gh")');
    expect(reads).toContain(`(subpath "${DIRS.run}")`);
  });

  it("I-77: denies heel's state as the profile's last rule, after the work root is granted", () => {
    const lines = rules(plan().profile);
    expect(lines.at(-1)).toBe(
      '(deny file-read* file-write* (subpath "/Users/me/.heel") (with errno 2))',
    );
    expect(lines.slice(-3, -1)).toEqual([
      '(allow file-read-metadata (literal "/Users/me") (literal "/Users") (literal "/"))',
      '(allow file-read* file-write* (subpath "/Users/me/code"))',
    ]);
  });

  it("I-77: a protected directory holding the work root is denied before it; the rest after", () => {
    // A local MCP server's work root sits inside heel's home.
    const host = { ...HOST, protect: ["/Users/me/.heel", "/Users/me/.heel/heel.db"] };
    const work = "/Users/me/.heel/mcp/notes";
    const lines = rules(planSeatbelt(host, { ...SPEC, workRoot: work, cwd: work }, INPUT).profile);
    expect(lines.slice(-4)).toEqual([
      '(deny file-read* file-write* (subpath "/Users/me/.heel") (with errno 2))',
      '(allow file-read-metadata (literal "/Users/me/.heel/mcp") (literal "/Users/me/.heel") (literal "/Users/me") (literal "/Users") (literal "/"))',
      '(allow file-read* file-write* (subpath "/Users/me/.heel/mcp/notes"))',
      '(deny file-read* file-write* (subpath "/Users/me/.heel/heel.db") (with errno 2))',
    ]);
  });

  it("I-77: refuses a work root, read-only path or library that would cover heel's home", () => {
    expect(() => plan({ workRoot: "/Users/me", cwd: "/Users/me" })).toThrow(SandboxSpecError);
    expect(() => plan({ workRoot: "/srv/w", cwd: "/srv/w", readOnlyPaths: ["/Users/me"] })).toThrow(
      /expose heel's own files/,
    );
    expect(() => plan({}, { libraryTrees: ["/Users"] })).toThrow(SandboxSpecError);
  });

  it("I-77: with egress, allows exactly one TCP target: the proxy's port on IPv4 loopback", () => {
    const egress = plan(
      { network: { kind: "egress", allow: ["api.github.com"] } },
      { proxyPort: 61234, trust: "PEM" },
    );
    const network = rules(egress.profile).filter((line) => line.includes("network"));
    // tcp4: `ip` with localhost also matches [::1], where the proxy doesn't listen.
    expect(network).toEqual(['(allow network-outbound (remote tcp4 "localhost:61234"))']);
    expect(egress.env["HTTPS_PROXY"]).toBe("http://127.0.0.1:61234");
    expect(egress.env["NODE_USE_ENV_PROXY"]).toBe("1");
    expect(rules(plan().profile).filter((line) => line.includes("network"))).toEqual([]);
  });

  it("I-79: needs a proxy port and a CA bundle exactly when the network is egress, credential hosts or not", () => {
    const egress = { network: { kind: "egress", allow: ["api.github.com"] } } as const;
    expect(() => plan({}, { proxyPort: 1 })).toThrow(SandboxSpecError);
    expect(() => plan({}, { trust: "PEM" })).toThrow(/CA bundle/);
    expect(() => plan(egress, { trust: "PEM" })).toThrow(SandboxSpecError);
    expect(() => plan(egress, { proxyPort: 1 })).toThrow(/CA bundle/);
    // Without trustd, Go and the rest verify from this file.
    const p = plan(egress, { proxyPort: 1, trust: "PEM" });
    expect(p.env["SSL_CERT_FILE"]).toBe(`${DIRS.run}/ca.pem`);
    expect(p.files).toEqual([{ path: `${DIRS.run}/ca.pem`, data: Buffer.from("PEM") }]);
  });

  it("I-79: looks up no system service but user lookup: never trustd, which fetches for the program", () => {
    for (const profile of [plan().profile, plan(EGRESS, { proxyPort: 1, trust: "PEM" }).profile]) {
      const lookups = rules(profile).filter((line) => line.includes("mach-"));
      expect(lookups).toEqual([
        '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
      ]);
      expect(profile).not.toContain("trustd");
    }
  });

  it("I-77: of the Homebrew prefixes reads only programs and libraries, never etc or var", () => {
    const lines = rules(plan().profile);
    const system = lines.findIndex((line) => line.includes('(subpath "/usr")'));
    const hidden = lines.indexOf(
      '(deny file-read* (subpath "/usr/local") (subpath "/opt/homebrew") (with errno 2))',
    );
    expect(hidden).toBeGreaterThan(system);
    const shown = lines[hidden + 1] ?? "";
    for (const prefix of ["/usr/local", "/opt/homebrew"]) {
      for (const dir of ["bin", "lib", "opt", "Cellar", "share"]) {
        expect(shown).toContain(`(subpath "${prefix}/${dir}")`);
      }
    }
    const granted = lines.slice(hidden + 1).filter((line) => line.startsWith("(allow"));
    for (const line of granted)
      expect(line).not.toMatch(/"(\/usr\/local|\/opt\/homebrew)\/(etc|var)/);
  });

  it("I-77: denies every protected path, and refuses a grant covering any of them", () => {
    const host = {
      ...HOST,
      protect: ["/Users/me/.heel", "/srv/heel/heel.db", "/srv/keys/master.key"],
    };
    const p = planSeatbelt(host, SPEC, INPUT);
    expect(rules(p.profile).at(-1)).toBe(
      '(deny file-read* file-write* (subpath "/Users/me/.heel") (subpath "/srv/heel/heel.db") (subpath "/srv/keys/master.key") (with errno 2))',
    );
    expect(() =>
      planSeatbelt(host, { ...SPEC, workRoot: "/srv/heel", cwd: "/srv/heel" }, INPUT),
    ).toThrow(/heel\.db/);
    expect(() => planSeatbelt(host, { ...SPEC, readOnlyPaths: ["/srv/keys"] }, INPUT)).toThrow(
      /master\.key/,
    );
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
