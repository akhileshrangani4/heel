import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { MACOS } from "../../src/cli/install/layout.ts";
import { main } from "../../src/cli/main.ts";
import { FakeHost, NVM_HEEL, personIo } from "./fake-host.ts";

/**
 * The person's heel once `sudo heel install` put its own on the PATH: an
 * npm heel still earlier on the PATH says which heel it is, where the person
 * types admin commands, and nowhere an agent reads.
 */

const INSTALLED = "/opt/heel/lib/node_modules/useheel";
const SAYS = `! This heel is the one in ${NVM_HEEL}. Remove it, so heel runs /usr/local/bin/heel, which only root can change: npm rm -g useheel\n`;

function withLauncher(): FakeHost {
  const host = new FakeHost();
  host.addLauncher(MACOS);
  return host;
}

describe("an admin command from npm's heel, with heel's launcher on the PATH", () => {
  it("says once, on stderr, which heel it is and how to remove it, then runs the command", async () => {
    const host = withLauncher();
    const { io, out } = personIo(host);
    expect(await main(["status"], io)).toBe(EXIT.ok);
    expect(out.stderr).toBe(SAYS);
    expect(out.stdout).toBe("");
    expect(host.calls).toHaveLength(1);
  });

  it("says nothing from the launcher itself, or where there's no launcher yet", async () => {
    const launcher = withLauncher();
    launcher.packageDir = INSTALLED;
    const ran = personIo(launcher);
    await main(["status"], ran.io);
    expect(ran.out.stderr).toBe("");
    const before = personIo(new FakeHost());
    await main(["status"], before.io);
    expect(before.out.stderr).toBe("");
  });

  it("never points at a launcher your account could change", async () => {
    const host = withLauncher();
    host.file("/usr/local/bin/heel", 501, 0o755);
    const { io, out } = personIo(host);
    await main(["status"], io);
    expect(out.stderr).toBe("");
  });

  it("says nothing on the agent's side: heel run, help and --version", async () => {
    for (const argv of [["run", "--", "gh", "pr", "list"], ["help"], ["--version"]]) {
      const { io, out } = personIo(withLauncher(), { env: {} });
      await main(argv, io);
      expect(out.stderr).not.toContain("This heel is the one in");
      expect(out.stdout).not.toContain("This heel is the one in");
    }
  });
});

describe("heel update, where heel runs as its own user", () => {
  it("points at sudo heel install, from any heel, and runs no npm", async () => {
    for (const packageDir of [NVM_HEEL, INSTALLED]) {
      const host = withLauncher();
      host.packageDir = packageDir;
      const exec: string[][] = [];
      const { io, out } = personIo(host, {
        exec: async (command, args) => {
          exec.push([command, ...args]);
          return { code: 0, output: "" };
        },
      });
      expect(await main(["update"], io)).toBe(EXIT.ok);
      expect(out.stdout).toContain(
        "heel runs as _heel, from /opt/heel, which only root can change.",
      );
      expect(out.stdout).toContain("Next  sudo heel install");
      expect(exec).toEqual([]);
      expect(host.calls).toEqual([]);
    }
  });
});
