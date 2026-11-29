/**
 * What the sandboxed program can read and write, and how its arguments reach
 * it, under real bubblewrap. Setup is in sandbox-harness.ts.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runSandboxed, SandboxSpecError, startSandboxed } from "../../src/runner/index.ts";
import {
  FAKE_CLI,
  fakeCli,
  host,
  report,
  requireHost,
  tempDir,
  workRoot,
} from "./sandbox-harness.ts";

describe.skipIf(host === undefined)("sandbox runner under real bubblewrap", () => {
  describe("filesystem", () => {
    it("I-34: the program can't overwrite its binary or anything heel mounts", async () => {
      const spec = fakeCli([
        "overwrite",
        requireHost().node,
        FAKE_CLI,
        "/usr/bin/env",
        "/heel/home/../relay.ts",
      ]);
      const seen = report(await runSandboxed(requireHost(), spec));
      expect(seen[requireHost().node]).toMatch(/^(EROFS|EACCES)$/);
      expect(seen[FAKE_CLI]).toMatch(/^(EROFS|EACCES)$/);
      expect(seen["/usr/bin/env"]).toMatch(/^(EROFS|EACCES)$/);
      expect(seen["/heel/home/../relay.ts"]).not.toBe("written");
      // The host copies are untouched.
      expect(readFileSync(FAKE_CLI, "utf8")).toContain("A stand-in CLI");
    });

    it("I-34: a binary inside the agent's work root is refused before anything runs", async () => {
      const { root, cwd } = workRoot();
      const planted = join(root, "gh");
      copyFileSync("/usr/bin/true", planted);
      await expect(
        startSandboxed(requireHost(), { binary: planted, args: [], workRoot: root, cwd }),
      ).rejects.toBeInstanceOf(SandboxSpecError);
    });

    it("mounts the work root read-write and nothing else of the host", async () => {
      const elsewhere = tempDir("heel-e2e-elsewhere-");
      writeFileSync(join(elsewhere, "secret.txt"), "not for the agent\n");
      const spec = fakeCli([]);
      writeFileSync(join(spec.workRoot, "visible.txt"), "checkout file\n");
      const repoPackage = fileURLToPath(new URL("../../package.json", import.meta.url));
      const probed = [
        join(spec.workRoot, "visible.txt"),
        join(elsewhere, "secret.txt"),
        repoPackage,
        "/etc/passwd",
        "/etc/shadow",
        "/root",
      ];
      const seen = report(
        await runSandboxed(requireHost(), {
          ...spec,
          args: [FAKE_CLI, "inspect", "GH_TOKEN", ...probed],
        }),
      );

      expect(seen["cwd"]).toBe(spec.cwd);
      expect(seen["stdin"]).toBe("/dev/null");
      expect(seen["paths"]).toEqual({
        [join(spec.workRoot, "visible.txt")]: true,
        [join(elsewhere, "secret.txt")]: false,
        [repoPackage]: false,
        "/etc/passwd": false,
        "/etc/shadow": false,
        "/root": false,
      });

      const write = report(
        await runSandboxed(requireHost(), {
          ...spec,
          args: [FAKE_CLI, "overwrite", join(spec.cwd, "out.txt")],
        }),
      );
      expect(write[join(spec.cwd, "out.txt")]).toBe("written");
      expect(existsSync(join(spec.cwd, "out.txt"))).toBe(true);
    });

    it("I-30: arguments reach the program verbatim, with no shell to interpret them", async () => {
      const args = ["a; touch /tmp/pwned", "$(id)", "`id`", "*", "x > y", "--flag=$HOME", ""];
      const seen = report(await runSandboxed(requireHost(), fakeCli(["args", ...args])));
      expect(seen["args"]).toEqual(args);
    });
  });
});
