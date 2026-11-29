import { describe, expect, it } from "vitest";
import { GH_TABLE } from "../../src/definitions/cli/generated/gh-table.ts";
import { ghMergeBypassFlags } from "../../src/definitions/cli/gh.ts";
import { normalizeCliArgv } from "../../src/definitions/cli/index.ts";
import { GH_REDIRECT_FLAGS, GH_RESERVED_ENV } from "../../src/definitions/cli/redirect.ts";
import { meaning } from "../helpers/cli-argv.ts";
import { gh } from "./gh.ts";

/** `gh workflow run --json` is a bool: it reads the inputs as JSON from stdin. */
function jsonKind(command: string): "bool" | "value" {
  if (command === "workflow run") return "bool";
  return "value";
}

describe("gh: what heel refuses before rules", () => {
  it("I-70: deploy keys, SSH keys, secrets, variables and raw gh api calls are persistence", () => {
    for (const args of [
      // heel can't tell what a raw call does, so a read is persistence too.
      ["api", "/user"],
      ["api", "-X", "PUT", "repos/acme/web/contents/.github/workflows/x.yml", "-f", "content=x"],
      ["api", "graphql", "-f", "query=x"],
      ["repo", "deploy-key", "add", "k.pub"],
      ["ssh-key", "add", "k.pub"],
      ["secret", "set", "TOKEN", "--body", "x"],
      ["variable", "set", "NAME", "--body", "x"],
    ]) {
      expect(gh(...args).persistence, args.join(" ")).toBe(true);
    }
    expect(gh("pr", "view", "1").persistence).toBeUndefined();
  });

  it("refuses commands that run git in the agent's checkout with the token set", () => {
    for (const [args, command] of [
      [["pr", "checkout", "12"], "gh pr checkout"],
      [["pr", "co", "12"], "gh pr checkout"],
      [["repo", "clone", "acme/web"], "gh repo clone"],
      [["repo", "sync"], "gh repo sync"],
    ] as const) {
      expect(gh(...args).refusals).toContainEqual({ kind: "runs_repo_code", command });
    }
  });

  it("detects --hostname, the spec's redirect flag, wherever it appears", () => {
    expect(GH_REDIRECT_FLAGS).toEqual(["hostname"]);
    for (const args of [
      ["api", "--hostname", "evil.example", "/user"],
      ["api", "/user", "--hostname=evil.example"],
      ["auth", "status", "-h", "evil.example"],
    ]) {
      expect(gh(...args).refusals).toContainEqual({
        kind: "redirects_endpoint",
        option: "--hostname",
      });
    }
  });

  it("detects a --repo on another host as a redirect, and sets no repo", () => {
    for (const repo of ["ghe.corp.com/acme/web", "https://ghe.corp.com/acme/web"]) {
      const view = gh("pr", "view", "1", "--repo", repo);
      expect(view.refusals).toContainEqual({ kind: "redirects_endpoint", option: "--repo" });
      expect(view.repo).toBeUndefined();
    }
    expect(gh("pr", "view", "1", "--repo", "github.com/acme/web").refusals).toEqual([]);
  });

  it("takes the repo from a github.com URL, and refuses one it can't pin or that disagrees with -R", () => {
    expect(gh("pr", "comment", "https://github.com/Acme/Web/pull/7", "--body", "x").repo).toBe(
      "acme/web",
    );
    expect(gh("issue", "view", "HTTP://GITHUB.COM/acme/web/issues/5#top").repo).toBe("acme/web");
    for (const url of [
      "https://www.github.com/evil/other/pull/7",
      "https://evil.github.com/evil/other/pull/7",
      "https://github.com:443/evil/other/pull/7",
      "https://x@github.com/evil/other/pull/7",
      "https://WWW.GitHub.com/evil/other/pull/7",
      "https://ghe.corp.example/evil/other/pull/7",
      "https:github.com/evil/other/pull/7",
      "https://github.com/evil/other/issues/7",
      "https://github.com/evil/other/PULL/7",
      "https://github.com/evil/other.git/pull/7",
      "https://github.com/acme/web/pull/7?%2e",
      "https://github.com/acme/web",
    ]) {
      for (const args of [
        ["pr", "comment", url, "-R", "acme/web", "--body", "x"],
        ["pr", "close", url, "-R", "acme/web"],
      ]) {
        expect(gh(...args).refusals, url).toContainEqual({ kind: "ambiguous_repo", argument: url });
      }
    }
    expect(
      gh("pr", "comment", "https://github.com/evil/other/pull/7", "-R", "acme/web").refusals,
    ).toContainEqual({ kind: "ambiguous_repo", argument: "https://github.com/evil/other/pull/7" });
    // Outside pr and issue, gh reads no URL heel maps, so any URL argument is refused.
    expect(gh("run", "view", "https://github.com/acme/web/pull/7").refusals).toContainEqual(
      expect.objectContaining({ kind: "ambiguous_repo" }),
    );
  });

  it("reads --json as taking its field list, as gh does", () => {
    const view = gh("pr", "view", "-R", "acme/web", "--json", "title", "7");
    expect(view.cli.flags["json"]).toBe("title");
    expect(view.refusals).toEqual([]);
    expect(gh("pr", "view", "7", "-R", "acme/web", "--json=title").refusals).toEqual([]);
    const smuggled = gh(
      "pr",
      "view",
      "-R",
      "acme/web",
      "--json",
      "title",
      "https://github.com/other/repo/pull/1",
    );
    expect(smuggled.refusals).toContainEqual(expect.objectContaining({ kind: "ambiguous_repo" }));
  });

  it("types every gh --json that lists fields as taking a value", () => {
    for (const [key, def] of Object.entries(GH_TABLE.commands)) {
      const json = [...(def.local ?? []), ...(def.persistent ?? [])].find(([n]) => n === "json");
      if (json !== undefined) expect(json[2], key).toBe(jsonKind(key));
    }
  });

  it("reserves the spec's GH_* overrides: heel sets them, never the agent", () => {
    for (const name of ["GH_HOST", "GH_REPO", "GH_DEBUG", "GH_CONFIG_DIR", "GH_TOKEN"]) {
      expect(GH_RESERVED_ENV).toContain(name);
    }
  });

  it("names the merge flags that skip required checks", () => {
    expect(ghMergeBypassFlags(gh("pr", "merge", "1", "--admin"))).toEqual(["admin"]);
    expect(ghMergeBypassFlags(gh("pr", "merge", "--auto", "1", "--admin"))).toEqual([
      "admin",
      "auto",
    ]);
    expect(ghMergeBypassFlags(gh("pr", "merge", "1", "--admin=false"))).toEqual([]);
    expect(ghMergeBypassFlags(gh("pr", "view", "1"))).toEqual([]);
  });

  it("dispatches by argv[0]: normalizeCliArgv routes gh to this parser", () => {
    expect(meaning(normalizeCliArgv(["gh", "pr", "view", "1"]))).toEqual(
      meaning(gh("pr", "view", "1")),
    );
  });
});
