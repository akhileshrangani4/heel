import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SandboxResult } from "../../src/runner/run.ts";
import {
  CURL_COULDNT_CONNECT,
  curlRefused,
  escapeVerdict,
  trialRan,
  verifyChecked,
} from "../../src/runner/seatbelt-escape.ts";
import { planSeatbelt, seatbeltDirs } from "../../src/runner/seatbelt-plan.ts";
import { seatbeltProfile, splitProtect } from "../../src/runner/seatbelt-profile.ts";
import type { SandboxSpec, SeatbeltHost } from "../../src/runner/spec.ts";
import { canonicalPath, pathKey } from "../../src/util/canonical-path.ts";

const HOST: SeatbeltHost = {
  kind: "seatbelt",
  sandboxExec: "/usr/bin/sandbox-exec",
  node: "/opt/node/bin/node",
  protect: [],
};
const SPEC: SandboxSpec = { binary: "/usr/bin/true", args: [], workRoot: "/w", cwd: "/w" };
const DIRS = seatbeltDirs("/private/var/folders/xy/T/heel-sandbox-abc");

function rules(profile: string): string[] {
  return profile.trim().split("\n");
}

function result(code: number, stdout = "", stderr = ""): SandboxResult {
  return {
    outcome: { kind: "exited", code },
    stdout: Buffer.from(stdout),
    stderr: Buffer.from(stderr),
  };
}

describe("the macOS probe's escape trials", () => {
  it("I-79: fails when anything reached the trial's listener", () => {
    expect(escapeVerdict("a direct connection", 0)).toBeUndefined();
    expect(escapeVerdict("a direct connection", 1)).toMatchObject({
      ok: false,
      code: "sandbox_not_enforced",
    });
  });

  it("I-79: counts the direct-connection trial only when curl was refused a connection", () => {
    expect(curlRefused(result(CURL_COULDNT_CONNECT))).toBeUndefined();
    // Connected and got nothing (56), timed out (28), or never ran (sandbox-exec's 65 and 71).
    for (const code of [0, 28, 56, 65, 71]) expect(curlRefused(result(code))).toMatch(/curl/);
    const killed: SandboxResult = { ...result(0), outcome: { kind: "limit", limit: "time" } };
    expect(curlRefused(killed)).toMatch(/limit/);
  });

  it("I-79: counts the certificate trial only when security read the certificate and checked it", () => {
    // What it prints inside the sandbox, with no trust service to ask.
    expect(verifyChecked(result(1, "---\n", "Cert Verify Result: No error.\n"))).toBeUndefined();
    expect(verifyChecked(result(1, "***Error reading file /w/aia-leaf.pem\n"))).toMatch(
      /without checking/,
    );
    expect(verifyChecked(result(71, "", "Cert Verify Result: x"))).toMatch(/exit 71/);
    expect(verifyChecked(result(65))).toMatch(/exit 65/);
  });

  it("I-79: a trial that didn't run as expected fails the probe as proving nothing", () => {
    expect(trialRan("the certificate check", undefined)).toBeUndefined();
    expect(trialRan("the certificate check", "security ended with exit 71")).toEqual({
      ok: false,
      code: "sandbox_failed",
      message:
        "the certificate check trial didn't run as expected, so it proves nothing: security ended with exit 71",
    });
  });
});

describe("heel's state, named in another case", () => {
  it("I-77: compares heel's state with grants without case, as Seatbelt and a Mac's disk do", () => {
    const host: SeatbeltHost = { ...HOST, protect: ["/PRIVATE/TMP/CLAUDE-501/heelhome"] };
    const work = "/private/tmp/claude-501";
    expect(() =>
      planSeatbelt(
        host,
        { ...SPEC, workRoot: work, cwd: work },
        { dirs: DIRS, realPath: (path) => path },
      ),
    ).toThrow(/expose heel's own files/);
    // Past the plan, the deny still comes last: no work root grant can cover it.
    const profile = seatbeltProfile({
      readTrees: [],
      readFiles: [],
      writeTrees: [],
      workRoot: work,
      protect: host.protect,
    });
    expect(rules(profile).at(-1)).toBe(
      '(deny file-read* file-write* (subpath "/PRIVATE/TMP/CLAUDE-501/heelhome") (with errno 2))',
    );
    expect(
      splitProtect(["/USERS/ME/.HEEL", "/Users/me/.heel/heel.db"], "/Users/me/.heel/mcp/x"),
    ).toEqual({
      around: ["/USERS/ME/.HEEL"],
      rest: ["/Users/me/.heel/heel.db"],
    });
  });
});

describe("canonicalPath and pathKey", () => {
  it("I-77: resolves links, and a path that doesn't exist yet as far as it does", () => {
    const dir = canonicalPath(mkdtempSync(join(tmpdir(), "heel-canonical-")));
    try {
      mkdirSync(join(dir, "real"));
      symlinkSync(join(dir, "real"), join(dir, "link"));
      expect(canonicalPath(join(dir, "link"))).toBe(join(dir, "real"));
      expect(canonicalPath(join(dir, "link", "heel.db-wal"))).toBe(
        join(dir, "real", "heel.db-wal"),
      );
      expect(canonicalPath(join(dir, "nope", "deeper"))).toBe(join(dir, "nope", "deeper"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "darwin")(
    "I-77: spells a path in the case a Mac's disk stores it",
    () => {
      const dir = canonicalPath(mkdtempSync(join(tmpdir(), "heel-canonical-")));
      try {
        mkdirSync(join(dir, "heelhome"));
        const upper = join(dir, "heelhome").toUpperCase();
        expect(canonicalPath(upper)).toBe(join(dir, "heelhome"));
        expect(canonicalPath(join(upper, "heel.db-wal"))).toBe(
          join(dir, "heelhome", "heel.db-wal"),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("I-77: folds case and Unicode normalization on macOS only", () => {
    expect(pathKey("/Users/Me/Café", "darwin")).toBe(pathKey("/users/me/café", "darwin"));
    expect(pathKey("/Users/Me", "linux")).toBe("/Users/Me");
  });
});
