import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { isPersonUid } from "../../src/cli/as-me.ts";
import { codeModeStatus } from "../../src/cli/commands/status.ts";
import { EXIT } from "../../src/cli/common.ts";
import { encodeMasterKey, MASTER_KEY_ENV } from "../../src/vault/key.ts";
import { heelHome, run } from "./run-cli.ts";

const REPO_ROOT = join(import.meta.dirname, "..", "..");

describe("heel status on code mode", () => {
  it("says heel runs but code mode can't, with the reason, when the startup check failed", () => {
    expect(
      codeModeStatus({
        state: "broken",
        reason:
          "the code-mode helper couldn't start: node: OpenSSL configuration error: x (more in heel's log: heel logs)",
      }),
    ).toEqual({
      value: "can't run",
      problem:
        "Code mode can't run, so every run_code call fails: the code-mode helper couldn't start: node: OpenSSL configuration error: x (more in heel's log: heel logs)",
    });
    expect(codeModeStatus({ state: "broken", reason: "the sandbox didn't start" })?.problem).toBe(
      "Code mode can't run, so every run_code call fails: the sandbox didn't start (more in: heel logs)",
    );
  });

  it("says ready or checking, and nothing for a heel with no agent plane", () => {
    expect(codeModeStatus({ state: "ready" })).toEqual({ value: "ready", problem: null });
    expect(codeModeStatus({ state: "checking" })?.value).toBe("checking…");
    expect(codeModeStatus(null)).toBeNull();
    expect(codeModeStatus(undefined)).toBeNull();
  });
});

describe("heel CLI", () => {
  it("vault init creates a 0600 master key once and never replaces it", async () => {
    const home = heelHome();
    const first = await run(["vault", "init"], { HEEL_HOME: home });
    expect(first.code).toBe(EXIT.ok);
    const keyFile = join(home, "master.key");
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);

    const second = await run(["vault", "init"], { HEEL_HOME: home });
    expect(second.code).toBe(EXIT.failed);
    expect(second.stderr).toContain("never replaces");
  });

  it("serve with providers.google but no client secret says which secret, without a stack", async () => {
    const home = heelHome();
    writeFileSync(
      join(home, "heel.yaml"),
      "admin_socket: run/admin.sock\nlisten:\n  agent: 127.0.0.1:0\n  human: 127.0.0.1:0\n" +
        "providers:\n  google:\n    client_id: test-client.apps.googleusercontent.com\n",
    );

    const served = await run(["serve"], {
      HEEL_HOME: home,
      [MASTER_KEY_ENV]: encodeMasterKey(randomBytes(32)),
    });

    expect(served.code).toBe(EXIT.config);
    expect(served.stderr).toContain("no secret: set HEEL_GOOGLE_CLIENT_SECRET or create");
    expect(served.stderr).toContain("google-client-secret");
    expect(served.stderr).not.toContain("    at ");
  });

  it("bin/heel.js serve boots under Node type stripping and stops cleanly on SIGTERM", async () => {
    const home = heelHome();
    const env = {
      PATH: process.env["PATH"],
      HEEL_HOME: home,
      [MASTER_KEY_ENV]: encodeMasterKey(randomBytes(32)),
    };
    // --as-me: this test runs as a person's own account, which heel refuses otherwise.
    const child = spawn(process.execPath, [join(REPO_ROOT, "bin", "heel.js"), "serve", "--as-me"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    onTestFinished(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const exited = new Promise<number | null>((resolve) =>
      child.on("exit", (code) => resolve(code)),
    );

    const messages: string[] = [];
    await new Promise<void>((resolve, reject) => {
      let buffered = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buffered += chunk.toString("utf8");
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          const parsed: unknown = JSON.parse(line);
          if (typeof parsed === "object" && parsed !== null && "msg" in parsed) {
            messages.push(String(parsed.msg));
          }
          if (messages.includes("agent plane listening")) resolve();
        }
      });
      child.on("exit", (code) => reject(new Error(`heel serve exited ${code}: ${stderr}`)));
    });

    expect(messages).toEqual(
      expect.arrayContaining(["vault open", "human plane listening", "agent plane listening"]),
    );
    expect(existsSync(join(home, "run", "admin.sock"))).toBe(true);

    child.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(existsSync(join(home, "run", "admin.sock"))).toBe(false);
  });

  it("I-84: bin/heel.js start --as-me hands the flag to the heel it starts; without it, a person's account is refused", async () => {
    const home = heelHome();
    const env = {
      PATH: process.env["PATH"],
      HEEL_HOME: home,
      [MASTER_KEY_ENV]: encodeMasterKey(randomBytes(32)),
    };
    const heel = (args: string[]) =>
      spawnSync(process.execPath, [join(REPO_ROOT, "bin", "heel.js"), ...args], {
        env,
        encoding: "utf8",
      });
    if (isPersonUid(process.platform, process.getuid?.() ?? 0)) {
      const refused = heel(["start"]);
      expect(refused.status).toBe(EXIT.failed);
      expect(refused.stderr).toContain("heel start --as-me");
      expect(existsSync(join(home, "run", "admin.sock"))).toBe(false);
    }
    const started = heel(["start", "--as-me"]);
    onTestFinished(() => {
      heel(["stop"]);
    });
    expect(started.stdout + started.stderr).toContain("heel is running in the background");
    expect(started.status).toBe(EXIT.ok);
    expect(heel(["stop"]).status).toBe(EXIT.ok);
  }, 60_000);
});
