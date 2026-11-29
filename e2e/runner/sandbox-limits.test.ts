/**
 * The sandbox's time, output, memory and process limits, and teardown when
 * the caller aborts, under real bubblewrap. Setup is in sandbox-harness.ts.
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runSandboxed } from "../../src/runner/index.ts";
import { fakeCli, host, report, requireHost, startSleeper } from "./sandbox-harness.ts";

/** Whether a path stops existing within `ms`, polling every 20 ms. */
async function goneWithin(path: string, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (existsSync(path)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

describe.skipIf(host === undefined)("sandbox runner under real bubblewrap", () => {
  describe("limits and teardown", () => {
    it("kills a program that passes its wall time", async () => {
      const started = Date.now();
      const result = await runSandboxed(
        requireHost(),
        fakeCli(["sleep", "30000"], { limits: { wallTimeMs: 1000 } }),
      );
      expect(result.outcome).toEqual({ kind: "limit", limit: "time" });
      expect(Date.now() - started).toBeLessThan(10_000);
    });

    it("stops a program that passes the output limit", async () => {
      const result = await runSandboxed(
        requireHost(),
        fakeCli(["spew", "200000"], { limits: { maxOutputBytes: 10_000 } }),
      );
      expect(result.outcome).toEqual({ kind: "limit", limit: "output" });
      expect(result.stdout.length).toBeLessThanOrEqual(10_000);
    });

    it("caps the memory a program can allocate at the spec's 1 GiB default", async () => {
      const small = report(await runSandboxed(requireHost(), fakeCli(["alloc", "64"])));
      expect(small).toEqual({ result: "allocated", bytes: 64 * 1024 * 1024 });
      const large = report(await runSandboxed(requireHost(), fakeCli(["alloc", "1536"])));
      expect(large).toEqual({ result: "RangeError" });

      // Control: the same allocation succeeds once the limit allows it, so the limit is the cause.
      const raised = report(
        await runSandboxed(
          requireHost(),
          fakeCli(["alloc", "1536"], { limits: { memoryBytes: 3 * 1024 * 1024 * 1024 } }),
        ),
      );
      expect(raised).toEqual({ result: "allocated", bytes: 1536 * 1024 * 1024 });
    });

    it("caps the processes a program can start", async () => {
      const seen = report(
        await runSandboxed(
          requireHost(),
          fakeCli(["spawn", "120"], { limits: { maxProcesses: 64 } }),
        ),
      );
      expect(seen["started"]).toBeLessThan(120);
      expect(seen["failures"]).toContain("EAGAIN");
    });

    it("kills the whole sandbox when the caller aborts", async () => {
      const { pid, kill } = await startSleeper();
      await kill();
      // bwrap exits first; the kernel then tears down the rest of its pid namespace, which can
      // take a few milliseconds. The program must be gone within that window, not merely later.
      expect(await goneWithin(`/proc/${pid}`, 2_000)).toBe(true);
    });
  });
});
