import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, matchesGlob, normalize } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * CI's `what changed` job (.github/workflows/ci.yml) runs a slow or
 * OS-specific job on a PR only when the PR touches that job's group of paths.
 * These tests run on every PR, so a group can't drift from the repo: a path
 * renamed or removed, a new folder no group covers, or a suite that starts
 * importing code outside its group fails here, not on main after merge.
 */

const WORKFLOW = ".github/workflows/ci.yml";

/**
 * Files only `lint, typecheck, test` needs, which always runs. A new file
 * outside every group and this list fails the test, so someone decides.
 */
const ALWAYS_JOB_ONLY = [
  "test/**",
  "biome.json",
  "drizzle.config.ts",
  "tsconfig.build.json",
  "release-please-config.json",
  ".release-please-manifest.json",
  ".github/**",
  "**/.gitignore",
  ".gitattributes",
  "LICENSE",
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "taste/**",
  "corpus/**",
];

/** What each gated job runs. These files and what they import must sit in its group. */
const SUITES: Record<string, string[]> = {
  sandbox: ["e2e/runner/**"],
  codemode: ["test/codemode/**", "e2e/codemode/**"],
  admin_pipe: ["test/admin/pipe-auth.test.ts"],
  windows_install: ["test/e2e/windows/**", "src/cli/commands/install.ts"],
  looks_like: ["scripts/eval-looks-like.ts"],
};

const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" })
  .split("\n")
  .filter((file) => file !== "");

interface Workflow {
  jobs: Record<string, { if?: string; steps?: { id?: string; with?: { filters?: string } }[] }>;
}

function groups(): Record<string, string[]> {
  const workflow = parse(readFileSync(WORKFLOW, "utf8")) as Workflow;
  const step = workflow.jobs["changes"]?.steps?.find((s) => s.id === "filter");
  const filters = parse(step?.with?.filters ?? "") as Record<string, unknown[]>;
  return Object.fromEntries(
    Object.entries(filters).map(([name, patterns]) => [name, patterns.flat().map(String)]),
  );
}

const matches = (file: string, patterns: readonly string[]) =>
  patterns.some((pattern) => matchesGlob(file, pattern));

/** Repo files a TypeScript file imports by relative path. */
function directImports(file: string): string[] {
  if (!file.endsWith(".ts")) return [];
  const text = readFileSync(file, "utf8");
  const found = [...text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)];
  return found
    .map((match) => normalize(join(dirname(file), match[1] ?? "")))
    .filter((target) => tracked.includes(target));
}

describe("CI's what-changed groups", () => {
  it("has no path that matches nothing, as after a rename or a removal", () => {
    const dead = Object.entries(groups()).flatMap(([name, patterns]) =>
      patterns
        .filter((p) => !tracked.some((file) => matchesGlob(file, p)))
        .map((p) => `${name}: ${p}`),
    );
    expect(dead).toEqual([]);
  });

  it("puts every file in a group, or in the list only the always-run job needs", () => {
    const all = Object.values(groups()).flat();
    const loose = tracked.filter((file) => !matches(file, all) && !matches(file, ALWAYS_JOB_ONLY));
    expect(loose).toEqual([]);
  });

  it("keeps each gated job's suite, and the files it imports, in its group", () => {
    const all = groups();
    const outside = Object.entries(SUITES).flatMap(([name, suite]) => {
      const group = all[name] ?? [];
      const files = tracked.filter((file) => matches(file, suite));
      expect(files.length, `${name} has no files`).toBeGreaterThan(0);
      const needed = new Set([...files, ...files.flatMap(directImports)]);
      return [...needed].filter((file) => !matches(file, group)).map((file) => `${name}: ${file}`);
    });
    expect(outside).toEqual([]);
  });

  it("gates jobs only on groups that exist", () => {
    const workflow = parse(readFileSync(WORKFLOW, "utf8")) as Workflow;
    const used = Object.values(workflow.jobs).flatMap((job) =>
      [...(job.if ?? "").matchAll(/needs\.changes\.outputs\.(\w+)/g)].map((m) => m[1]),
    );
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => name === undefined || !(name in groups()))).toEqual([]);
  });
});
