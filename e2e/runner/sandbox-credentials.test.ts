/**
 * The sandboxed program gets the credential, and nothing the agent can see
 * carries it (I-34), under real bubblewrap. Setup is in sandbox-harness.ts.
 */
import { type ExecFileException, execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REDACTED, runSandboxed } from "../../src/runner/index.ts";
import { fakeCli, host, report, requireHost, startSleeper, TOKEN } from "./sandbox-harness.ts";

const TOKEN_SHA256 = createHash("sha256").update(TOKEN).digest("hex");

const canRunAsNobody = spawnSync("sudo", ["-n", "-u", "nobody", "true"]).status === 0;
const mustRunAsNobody = process.env["HEEL_REQUIRE_PRIVILEGED_TESTS"] === "1";

interface ProcessReport {
  readonly pid: number;
  readonly cmdline: readonly string[];
  readonly cmdlineHasCredential: boolean;
}

/** Every host command line, joined, for scanning. */
function allHostCommandLines(): string {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .map((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");
}

/** sudo's exit status: 0 when it succeeded, its own code when it has one, else 1. */
function exitCode(error: ExecFileException | null): number {
  if (error === null) return 0;
  if (typeof error.code === "number") return error.code;
  return 1;
}

function runAsNobody(args: readonly string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      "sudo",
      ["-n", "-u", "nobody", ...args],
      { encoding: "utf8", timeout: 10_000 },
      (error, _stdout, stderr) => resolve({ code: exitCode(error), stderr }),
    );
  });
}
describe.skipIf(host === undefined)("sandbox runner under real bubblewrap", () => {
  describe("credential isolation", () => {
    it("I-34: the program gets the credential, and the output the agent receives never carries it", async () => {
      const result = await runSandboxed(requireHost(), fakeCli(["inspect", "GH_TOKEN"]));
      const seen = report(result);

      expect(seen["credentialSha256"]).toBe(TOKEN_SHA256);
      expect(result.stdout.includes(TOKEN)).toBe(false);
      expect(result.stderr.includes(TOKEN)).toBe(false);
      expect(seen["env"]).toEqual({
        GH_TOKEN: REDACTED.toString("utf8"),
        HOME: "/heel/home",
        TMPDIR: "/tmp",
        PATH: "/usr/local/bin:/usr/bin:/bin",
        PWD: expect.any(String),
      });
    });

    it("I-34: no command line, inside the sandbox or on the host, carries the credential", async () => {
      const seen = report(await runSandboxed(requireHost(), fakeCli(["inspect", "GH_TOKEN"])));
      const inside = seen["processes"] as ProcessReport[];
      expect(inside.length).toBeGreaterThan(0);
      expect(inside.filter((process) => process.cmdlineHasCredential)).toEqual([]);

      // While a sandbox holding the credential runs, any host user can read every command line.
      await startSleeper();
      expect(allHostCommandLines().includes(TOKEN)).toBe(false);
    });

    it("I-34: the sandbox sees only its own processes, never heel's", async () => {
      const seen = report(await runSandboxed(requireHost(), fakeCli(["inspect", "GH_TOKEN"])));
      const inside = seen["processes"] as ProcessReport[];
      // bwrap's init and the program; nothing from the host's pid namespace.
      expect(inside.length).toBeLessThanOrEqual(3);
      for (const process of inside) {
        expect(process.cmdline.join(" ")).not.toMatch(/vitest/);
      }
      expect(inside.map((process) => process.cmdline[0])).toContain(requireHost().node);
    });

    it.skipIf(!canRunAsNobody && !mustRunAsNobody)(
      "I-34: another Unix user can't read the sandboxed program's environment",
      async () => {
        const { pid } = await startSleeper();

        // Control: the credential really is in that environment, for heel's own user.
        expect(readFileSync(`/proc/${pid}/environ`, "utf8")).toContain(`GH_TOKEN=${TOKEN}`);

        const asAgent = await runAsNobody(["cat", `/proc/${pid}/environ`]);
        expect(asAgent.code).not.toBe(0);
        expect(asAgent.stderr).toMatch(/Permission denied/);
      },
    );

    it("scrubs the credential even when it straddles two output chunks", async () => {
      const result = await runSandboxed(requireHost(), fakeCli(["print-env", "GH_TOKEN"]));
      expect(result.outcome).toEqual({ kind: "exited", code: 0 });
      expect(result.stdout.toString("utf8")).toBe(`before ${REDACTED.toString("utf8")} after\n`);
      expect(result.stderr.toString("utf8")).toBe(`before ${REDACTED.toString("utf8")} after\n`);
    });
  });
});
