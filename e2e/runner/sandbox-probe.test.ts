/**
 * The boot probe that decides whether this host can run the sandbox at all.
 * Setup is in sandbox-harness.ts.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { probeSandbox, type SandboxProbe } from "../../src/runner/index.ts";
import { host, probe, requireHost } from "./sandbox-harness.ts";

const PROBE_ONCE = fileURLToPath(new URL("./probe-once.ts", import.meta.url));

/** Why the probe found no sandbox, or "" when it found one. */
function detailOf(probe: SandboxProbe): string {
  if (probe.ok) return "";
  return probe.detail;
}

describe("boot probe", () => {
  it.skipIf(host === undefined)("passes on a host that can run the sandbox", () => {
    expect(probe.ok).toBe(true);
  });

  it("reports a missing bubblewrap", async () => {
    const missing = await probeSandbox({ bwrap: "/nonexistent/bwrap" });
    expect(missing).toMatchObject({ ok: false, reason: "bwrap_missing" });
    expect(detailOf(missing)).toMatch(/install the bubblewrap package/);
  });

  it.skipIf(host === undefined)(
    "reports missing user namespaces when the kernel refuses them",
    () => {
      // A user namespace may cap its own nesting at zero. Inside one, bwrap fails exactly as on a
      // host with user namespaces off, and the host's own setting is never touched.
      const restricted = spawnSync(
        "/usr/bin/unshare",
        [
          "--map-root-user",
          "/bin/sh",
          "-c",
          'echo 0 > /proc/sys/user/max_user_namespaces && exec "$0" "$1"',
          requireHost().node,
          PROBE_ONCE,
        ],
        { encoding: "utf8", timeout: 30_000 },
      );
      expect(restricted.status, restricted.stderr).toBe(0);
      const verdict: unknown = JSON.parse(restricted.stdout);
      expect(verdict).toMatchObject({ ok: false, reason: "userns_unavailable" });
      expect(verdict).toMatchObject({ detail: expect.stringMatching(/max_user_namespaces is 0/) });
    },
  );
});
