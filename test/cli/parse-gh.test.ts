import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { GH_TABLE } from "../../src/definitions/cli/generated/gh-table.ts";
import { normalizeGh, normalizeGhRepo } from "../../src/definitions/cli/gh.ts";
import {
  GH_ACTIONS,
  GH_PERSISTENCE,
  GH_RUNS_REPO_CODE,
  ghCommandMapping,
} from "../../src/definitions/cli/gh-actions.ts";
import type { CliArgv } from "../../src/definitions/cli/index.ts";
import { cobraOrderings, meaning } from "../helpers/cli-argv.ts";
import { gh } from "./gh.ts";

describe("gh: finding the verb", () => {
  it("I-32: a persistent flag before the verb still resolves the command", () => {
    const merge = gh("-R", "acme/web", "pr", "merge", "12", "--squash");
    expect(merge.cli).toMatchObject({ command: "gh", verb: "pr", subcommand: "merge" });
    expect(merge.action).toBe("github.merge");
    expect(merge.repo).toBe("acme/web");
    expect(merge.refusals).toEqual([]);
  });

  it("I-32: every order and spelling gh accepts for one merge means the same call", () => {
    const expected = meaning(gh("pr", "merge", "12", "--repo", "acme/web", "--squash", "-d"));
    fc.assert(
      fc.property(
        cobraOrderings({
          command: "gh",
          path: ["pr", "merge"],
          early: [
            [["-R", "acme/web"], ["-Racme/web"], ["--repo", "acme/web"], ["--repo=acme/web"]],
          ],
          late: [
            [["--squash"], ["-s"], ["--squash=true"]],
            [["-d"], ["--delete-branch"]],
          ],
          positionals: ["12"],
        }),
        (argv) => {
          expect(meaning(normalizeGh(argv))).toEqual(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("resolves gh's built-in aliases to their command", () => {
    expect(gh("pr", "ls").cli.subcommand).toBe("list");
    expect(gh("pr", "ls").action).toBe("github.read");
    expect(gh("pr", "co", "12").cli.subcommand).toBe("checkout");
  });

  it("denies config aliases and extensions: they aren't built-in commands", () => {
    for (const argv of [
      ["co", "12"],
      ["my-extension", "run"],
    ]) {
      expect(gh(...argv).refusals).toEqual([
        expect.objectContaining({ kind: "unparseable", reason: "unknown_command" }),
      ]);
    }
  });

  it("denies a flag the command doesn't define, rather than guessing its arity", () => {
    expect(gh("pr", "merge", "12", "--no-such-flag").refusals).toEqual([
      expect.objectContaining({ kind: "unparseable", reason: "unknown_flag" }),
    ]);
    // A local flag before its command is unknown where cobra reads it, and would swallow the verb.
    expect(gh("--admin", "pr", "merge", "12").refusals).toEqual([
      expect.objectContaining({ kind: "unparseable" }),
    ]);
  });

  it("keeps the raw argv exactly as sent", () => {
    const argv: CliArgv = ["gh", "-R", "Acme/Web", "pr", "view", "1"];
    expect(normalizeGh(argv).cli.argv).toEqual(argv);
  });

  it("marks --help as help: the program prints usage and runs nothing", () => {
    expect(gh("pr", "merge", "--help")).toMatchObject({ help: true, refusals: [] });
    expect(gh("pr", "merge", "12", "--help=false").help).toBe(false);
  });
});

describe("gh: action map", () => {
  it.each([
    [["pr", "view", "1"], "github.read", "read"],
    [["issue", "list"], "github.read", "read"],
    [["run", "view", "9"], "github.read", "read"],
    [["pr", "create", "--fill"], "github.pr.create", "write"],
    [["pr", "edit", "1", "--title", "x"], "github.pr.update", "write"],
    [["pr", "comment", "1", "--body", "x"], "github.comment", "write"],
    [["issue", "create", "--title", "x"], "github.issue.create", "write"],
    [["issue", "close", "4"], "github.issue.update", "write"],
    [["pr", "merge", "1"], "github.merge", "write"],
    [["api", "/user"], "github.api", "write"],
  ] as const)("%j is %s (%s)", (args, action, kind) => {
    expect(gh(...args)).toMatchObject({ action, kind });
  });

  it("I-20: a command with no mapping gets no action and no kind", () => {
    const unmapped = gh("gist", "list");
    expect(unmapped.action).toBeUndefined();
    expect(unmapped.kind).toBeUndefined();
    expect(unmapped.refusals).toEqual([]);
  });

  it("every mapped, persistent and repo-code command exists in the gh table", () => {
    const keys = [...Object.keys(GH_ACTIONS), ...GH_PERSISTENCE, ...GH_RUNS_REPO_CODE];
    for (const key of keys) expect(Object.hasOwn(GH_TABLE.commands, key), key).toBe(true);
  });

  it("looks up only its own entries, never Object.prototype", () => {
    expect(ghCommandMapping(["constructor"])).toBeUndefined();
    expect(ghCommandMapping(["toString"])).toBeUndefined();
  });

  it("normalizes --repo to a lower-cased owner/name on github.com", () => {
    expect(normalizeGhRepo("Acme/Web")).toBe("acme/web");
    expect(normalizeGhRepo("github.com/Acme/Web")).toBe("acme/web");
    expect(normalizeGhRepo("https://github.com/Acme/Web.git")).toBe("acme/web");
    expect(normalizeGhRepo("ghe.corp.com/acme/web")).toBeUndefined();
    expect(normalizeGhRepo("acme")).toBeUndefined();
    // Paths WHATWG URL would rewrite but Go's url.Parse, and so gh, reads as written.
    for (const value of [
      "https://github.com/evil/../acme/web",
      "https://github.com/evil/other\\..\\..\\acme\\web",
      "https://github.com/evil/other/%2e%2e/%2e%2e/acme/web",
      "https://github.com/acme/web/pull/1",
    ]) {
      expect(normalizeGhRepo(value), value).toBeUndefined();
    }
    expect(normalizeGhRepo("https://github.com/acme/web/")).toBe("acme/web");
    // pflag keeps the last value of a repeated string flag; so does heel.
    expect(gh("pr", "view", "1", "-R", "a/one", "-R", "b/two").repo).toBe("b/two");
  });

  it("reads -R on every group gh gives it, before or after the subcommand", () => {
    for (const args of [
      ["issue", "comment", "-R", "acme/web", "5", "--body", "x"],
      ["issue", "-R", "acme/web", "comment", "5", "--body", "x"],
      ["-R", "acme/web", "issue", "close", "5"],
      ["release", "upload", "v1", "a.zip", "-R", "acme/web"],
      ["run", "view", "123", "--repo=acme/web"],
      ["label", "list", "-R", "acme/web"],
      ["cache", "list", "-R", "acme/web"],
      ["ruleset", "view", "7", "-R", "acme/web"],
      ["workflow", "run", "ci.yml", "-R", "acme/web"],
      ["secret", "list", "-R", "acme/web"],
      ["variable", "get", "NAME", "-R", "acme/web"],
      ["repo", "deploy-key", "list", "-R", "acme/web"],
      ["repo", "read-file", "README.md", "-R", "acme/web"],
      ["discussion", "view", "3", "-R", "acme/web"],
    ]) {
      const parsed = gh(...args);
      expect(parsed.refusals, args.join(" ")).toEqual([]);
      expect(parsed.repo, args.join(" ")).toBe("acme/web");
      expect(parsed.takesRepo, args.join(" ")).toBe(true);
    }
    // Without -R or a URL these read the repo from git remotes, which rules can't see.
    expect(gh("issue", "comment", "5", "--body", "x")).toMatchObject({ takesRepo: true });
    expect(gh("issue", "comment", "5", "--body", "x").repo).toBeUndefined();
  });

  it("refuses an argument that names a second repo, unless it's -R's own", () => {
    for (const [args, argument] of [
      [["label", "clone", "evil/other", "-R", "acme/web"], "evil/other"],
      [["issue", "transfer", "5", "evil/other", "-R", "acme/web"], "evil/other"],
      [["issue", "develop", "5", "--branch-repo", "evil/other", "-R", "acme/web"], "evil/other"],
      [
        ["issue", "develop", "5", "--branch-repo", "ghe.corp.example/x/y", "-R", "acme/web"],
        "ghe.corp.example/x/y",
      ],
    ] as const) {
      expect(gh(...args).refusals, args.join(" ")).toContainEqual({
        kind: "ambiguous_repo",
        argument,
      });
    }
    expect(gh("issue", "transfer", "5", "Acme/Web", "-R", "acme/web").refusals).toEqual([]);
    expect(
      gh("issue", "develop", "5", "--branch-repo", "acme/web", "-R", "acme/web").refusals,
    ).toEqual([]);
  });

  it("treats an org or user secret, variable or ruleset as not the repo's, and refuses -R with it", () => {
    for (const [args, flag] of [
      [["secret", "set", "T", "--org", "acme", "-R", "acme/web"], "--org"],
      [["secret", "list", "--user", "-R", "acme/web"], "--user"],
      [["secret", "set", "T", "--repos", "evil/other", "-R", "acme/web"], "--repos"],
      [["variable", "list", "-o", "acme", "-R", "acme/web"], "--org"],
      [["ruleset", "list", "--org", "acme", "-R", "acme/web"], "--org"],
    ] as const) {
      expect(gh(...args).refusals, args.join(" ")).toContainEqual({
        kind: "ambiguous_repo",
        argument: flag,
      });
    }
    // Without -R it acts on the org, as before: no repo for a rule to match, and none required.
    const org = gh("secret", "list", "--org", "acme");
    expect(org.refusals).toEqual([]);
    expect(org.repo).toBeUndefined();
    expect(org.takesRepo).toBeUndefined();
  });
});
