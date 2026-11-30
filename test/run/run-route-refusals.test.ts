import { chmodSync, mkdirSync, mkdtempSync, renameSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cliPipeline } from "../helpers/cli-pipeline.ts";
import { ALLOW_GH } from "./run-route-helpers.ts";

describe("/run", () => {
  it("denies a command that prints the credential, whatever the rules say", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const answer = await h.run({ argv: ["gh", "auth", "token"], cwd: h.repo });
    expect(answer).toMatchObject({ status: 403, body: { reason: "credential_exposure" } });
    expect(h.started).toEqual([]);
  });

  it.each([
    [
      "kind: read",
      [
        "gh",
        "repo",
        "view",
        "acme/web",
        "--json",
        "name",
        "--jq",
        "$ENV.GH_TOKEN | explode | reverse | implode",
      ],
    ],
    ["kind: read", ["gh", "repo", "view", "acme/web", "--json", "name", "--jq", "env | keys"]],
    [
      "kind: read",
      ["gh", "pr", "list", "-R", "acme/web", "--json", "title", "-q", "$ENV.GH_TOKEN"],
    ],
    ["kind: read", ["gh", "pr", "list", "-R", "acme/web", "--json", "title", "--jq=env"]],
    ["action: github.api", ["gh", "api", "repos/acme/web", "--jq", "$ENV.GH_TOKEN"]],
  ])(
    "denies a --jq filter, which can read GH_TOKEN, under a rule allowing %s: %j",
    async (match, argv) => {
      const h = cliPipeline({
        owner: `rules:\n  - match: { command: gh, ${match} }\n    then: allow\n`,
      });
      const answer = await h.run({ argv, cwd: h.repo });
      expect(answer).toMatchObject({ status: 403, body: { reason: "credential_exposure" } });
      expect(h.started).toEqual([]);
    },
  );

  it("still runs a read with --json and --template", async () => {
    const h = cliPipeline({
      owner: "rules:\n  - match: { command: gh, kind: read }\n    then: allow\n",
    });
    const argv = ["gh", "repo", "view", "acme/web", "--json", "name", "--template", "{{.name}}"];
    const answer = await h.run({ argv, cwd: h.repo });
    expect(answer).toMatchObject({ status: 200, body: { status: "ran" } });
  });

  it("denies a command heel can't parse", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const answer = await h.run({ argv: ["gh", "my-alias"], cwd: h.repo });
    expect(answer).toMatchObject({ status: 403, body: { reason: "unsupported" } });
  });

  it("answers an ask with the approval to check back on", async () => {
    const h = cliPipeline({ owner: "rules:\n  - match: { command: gh }\n    then: ask\n" });
    const answer = await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.repo });
    expect(answer.status).toBe(202);
    expect(answer.body).toMatchObject({ status: "pending", approvalId: expect.any(String) });
    expect(h.started).toEqual([]);
  });

  it("treats a command with no CLI account as unknown", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const answer = await h.run({ argv: ["kubectl", "get", "pods"], cwd: h.repo });
    expect(answer).toMatchObject({ status: 404, body: { reason: "unknown_endpoint" } });
  });

  it("requires -R, so the repo rules see is the one gh uses", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const answer = await h.run({ argv: ["gh", "pr", "merge", "5"], cwd: h.repo });
    expect(answer).toMatchObject({ status: 403, body: { reason: "unsupported" } });
    expect(h.started).toEqual([]);
  });

  it.each([
    ["--body-file", "/proc/self/environ"],
    ["--body-file", "../../proc/self/environ"],
    ["-F", "x=@/proc/self/environ"],
    ["--body-file", "/heel/run/egress.sock"],
    ["--body-file", "/dev/fd/3"],
  ])("refuses an argument naming the sandbox's own files: %s %s", async (flag, value) => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const answer = await h.run({
      argv: ["gh", "issue", "create", "-R", "acme/web", "--title", "t", flag, value],
      cwd: h.repo,
    });
    expect(answer).toMatchObject({ status: 403, body: { reason: "unsupported" } });
  });

  it("refuses a work root whose path now leads somewhere else", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const moved = `${h.root}.moved`;
    renameSync(h.root, moved);
    const elsewhere = mkdtempSync(join(tmpdir(), "heel-elsewhere-"));
    symlinkSync(elsewhere, h.root);
    const answer = await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.root });
    expect(answer).toMatchObject({ status: 403, body: { reason: "workdir_not_allowed" } });
    expect(h.started).toEqual([]);
  });

  it("says when the directory doesn't exist on heel's machine, without the workdir hint", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const answer = await h.run({
      argv: ["gh", "pr", "list", "-R", "acme/web"],
      cwd: join(h.repo, "not-on-this-machine"),
    });
    expect(answer).toMatchObject({ status: 403, body: { reason: "workdir_missing" } });
    expect(answer).toMatchObject({
      body: { message: expect.stringContaining("doesn't exist on heel's machine") },
    });
    expect(answer).not.toMatchObject({
      body: { message: expect.stringContaining("heel_propose_rules with workdirs") },
    });
    expect(h.started).toEqual([]);
  });

  // Root opens anything, so these only show something as another user.
  it.skipIf(process.getuid?.() === 0).each([
    ["it", (locked: string) => locked],
    ["its parent", (locked: string) => join(locked, "src")],
  ])(
    "never runs in a workdir heel's user can't open (%s locked), and says so without the workdir hint",
    async (_, pick) => {
      const h = cliPipeline({ owner: ALLOW_GH });
      const locked = join(h.repo, "locked");
      mkdirSync(join(locked, "src"), { recursive: true });
      chmodSync(locked, 0o000);
      try {
        const answer = await h.run({
          argv: ["gh", "pr", "list", "-R", "acme/web"],
          cwd: pick(locked),
        });
        expect(answer).toMatchObject({ status: 403, body: { reason: "workdir_unreadable" } });
        expect(answer).toMatchObject({
          body: { message: expect.stringContaining("heel's machine can't open this directory") },
        });
        expect(answer).not.toMatchObject({
          body: { message: expect.stringContaining("heel_propose_rules with workdirs") },
        });
        expect(h.started).toEqual([]);
      } finally {
        chmodSync(locked, 0o700);
      }
    },
  );

  it("refuses a relative directory", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const answer = await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: "repo" });
    expect(answer).toMatchObject({ status: 400, body: { reason: "invalid_request" } });
  });

  it("refuses every command as a heel error when the sandbox isn't available", async () => {
    const h = cliPipeline({ owner: ALLOW_GH, sandbox: false });
    const answer = await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.repo });
    expect(answer).toMatchObject({
      status: 503,
      body: { status: "error", reason: "sandbox_unavailable" },
    });
    expect(h.started).toEqual([]);
  });

  it("refuses a CLI account reached from another surface", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const result = await h.pipeline.run({
      agent: h.agent,
      surface: "mcp",
      account: "github",
      tool: "gh",
      args: { argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.repo },
    });
    expect(result).toMatchObject({ status: "denied", reason: "unsupported" });
    expect(h.started).toEqual([]);
  });
});
