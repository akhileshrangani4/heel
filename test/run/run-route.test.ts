import { mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SandboxNetwork } from "../../src/runner/spec.ts";
import type { PauseTarget } from "../../src/store/pauses.ts";
import { approvals } from "../../src/store/schema/approvals.ts";
import { cliPipeline, GH_TEST_TOKEN } from "../helpers/cli-pipeline.ts";
import { ALLOW_GH } from "./run-route-helpers.ts";

function egressOf(network: SandboxNetwork | undefined) {
  if (network?.kind === "egress") return network;
  return undefined;
}

/** `/run` (D8b): the CLI runner's endpoint, through the real pipeline, with a fake sandbox. */

describe("/run", () => {
  it("runs an allowed command in the sandbox with heel's binary, the credential added at its proxy", async () => {
    const h = cliPipeline({ owner: ALLOW_GH, stdout: "#12 fix it\n" });
    const answer = await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.repo });
    expect(answer).toEqual({
      status: 200,
      body: { status: "ran", exitCode: 0, stdout: "#12 fix it\n", stderr: "" },
    });
    const [spec] = h.started;
    expect(spec?.binary).toBe("/usr/bin/gh");
    expect(spec?.args).toEqual(["pr", "list", "-R", "acme/web"]);
    expect(spec?.workRoot).toBe(h.root);
    expect(spec?.cwd).toBe(h.repo);
    // gh holds a placeholder; heel's proxy puts the token in GitHub's Authorization header.
    expect(spec?.secretEnv).toBeUndefined();
    const placeholder = spec?.env?.["GH_TOKEN"];
    expect(placeholder).toMatch(/^heel-placeholder-[0-9a-f]+$/);
    // git never reads the checkout, gh never reads the repo from it, and there's no /proc.
    expect(spec?.env).toMatchObject({ GIT_DIR: "/dev/null", GH_REPO: "acme/web" });
    expect(spec?.proc).toBe(false);
    expect(spec?.network).toMatchObject({
      kind: "egress",
      allow: ["api.github.com", "github.com"],
      inject: {
        hosts: ["api.github.com", "github.com"],
        auth: { type: "authorization", schemes: ["token", "bearer"] },
        placeholder,
      },
    });
    const inject = egressOf(spec?.network)?.inject;
    expect(await inject?.credential()).toBe(GH_TEST_TOKEN);
    // Still scrubbed from the output, in case an upstream echoes it.
    expect(spec?.secrets).toContain(GH_TEST_TOKEN);
  });

  it("stops injecting the token into a running command once a pause covers it", async () => {
    let paused = false;
    const targets: PauseTarget[] = [];
    const h = cliPipeline({
      owner: ALLOW_GH,
      paused: (target) => {
        targets.push(target);
        return paused;
      },
    });
    await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.repo });
    const network = h.started[0]?.network;
    const inject = egressOf(network)?.inject;
    expect(await inject?.credential()).toBe(GH_TEST_TOKEN);
    paused = true;
    await expect(inject?.credential()).rejects.toThrow(/paused/);
    // Asked about this call's own agent, owner, account and provider.
    expect(targets[0]).toMatchObject({
      agentId: h.agent.agentId,
      ownerId: h.agent.ownerId,
      account: "github",
    });
  });

  /** The network a gh command gets with `egress` as the account's hosts. */
  async function ghNetwork(egress: string[]) {
    const h = cliPipeline({
      owner: ALLOW_GH,
      settings: {
        transport: "cli",
        command: "gh",
        bin: "/usr/bin/gh",
        egress,
        credentialEnv: null,
      },
    });
    await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.repo });
    return h.started[0]?.network;
  }

  it("injects the token on GitHub's upload host when the operator allowed it", async () => {
    const network = await ghNetwork(["api.github.com", "github.com", "uploads.github.com"]);
    expect(network).toMatchObject({
      allow: ["api.github.com", "github.com", "uploads.github.com"],
      inject: { hosts: ["api.github.com", "github.com", "uploads.github.com"] },
    });
    const inject = egressOf(network)?.inject;
    expect(await inject?.credential()).toBe(GH_TEST_TOKEN);
  });

  it("matches an allowed GitHub host however the operator spelled it", async () => {
    const network = await ghNetwork(["api.github.com", "github.com", "Uploads.GitHub.com:443"]);
    expect(network).toMatchObject({
      inject: { hosts: ["api.github.com", "github.com", "Uploads.GitHub.com:443"] },
    });
  });

  it("never injects the token on an allowed host outside GitHub's fixed list", async () => {
    const network = await ghNetwork([
      "api.github.com",
      "github.com",
      "objects.githubusercontent.com",
      "codeload.github.com",
      "uploads.github.com.example.com",
      "uploads.github.com:8443",
      "example.com",
    ]);
    expect(network).toMatchObject({
      allow: expect.arrayContaining(["example.com", "uploads.github.com:8443"]),
      inject: { hosts: ["api.github.com", "github.com"] },
    });
  });

  it("doesn't inject the token on GitHub's upload host when the operator didn't allow it", async () => {
    const network = await ghNetwork(["api.github.com", "github.com"]);
    expect(network).toMatchObject({
      allow: ["api.github.com", "github.com"],
      inject: { hosts: ["api.github.com", "github.com"] },
    });
  });

  it("shows the agent's reason on the request, outside the call", async () => {
    const h = cliPipeline({ owner: "rules:\n  - match: { command: gh }\n    then: ask\n" });
    const answer = await h.run({
      argv: ["gh", "pr", "list", "-R", "acme/web"],
      cwd: h.repo,
      reason: "  Checking what is open  ",
    });
    expect(answer.status).toBe(202);
    const [row] = h.t.db.select().from(approvals).all();
    expect(row?.reason).toBe("Checking what is open");
    expect(JSON.stringify(row?.call)).not.toContain("Checking");
    expect(h.started).toEqual([]);
  });

  it("passes the command's own exit code through", async () => {
    const h = cliPipeline({ owner: ALLOW_GH, outcome: { kind: "exited", code: 4 } });
    const answer = await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.repo });
    expect(answer.body).toMatchObject({ status: "ran", exitCode: 4 });
  });

  it("reports a sandbox limit as an error, not as the command's exit", async () => {
    const h = cliPipeline({ owner: ALLOW_GH, outcome: { kind: "limit", limit: "time" } });
    const answer = await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: h.repo });
    expect(answer.body).toMatchObject({ status: "error", stopped: "time" });
  });

  it("denies a directory outside the agent's work roots", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const answer = await h.run({ argv: ["gh", "pr", "list", "-R", "acme/web"], cwd: tmpdir() });
    expect(answer).toMatchObject({ status: 403, body: { reason: "workdir_not_allowed" } });
    // The agent is told how to ask for it, not left at a dead end.
    expect(answer).toMatchObject({
      body: { message: expect.stringContaining("heel_propose_rules with workdirs") },
    });
    expect(h.started).toEqual([]);
  });

  it("follows symlinks before checking the directory", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    const outside = join(h.root, "..", `outside-${Date.now()}`);
    mkdirSync(outside);
    symlinkSync(outside, join(h.repo, "escape"));
    const answer = await h.run({
      argv: ["gh", "pr", "list", "-R", "acme/web"],
      cwd: join(h.repo, "escape"),
    });
    expect(answer).toMatchObject({ status: 403, body: { reason: "workdir_not_allowed" } });
    expect(h.started).toEqual([]);
  });
});
