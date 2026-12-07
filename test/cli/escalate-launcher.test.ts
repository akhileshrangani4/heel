import { describe, expect, it } from "vitest";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import { MACOS } from "../../src/cli/install/layout.ts";
import { main } from "../../src/cli/main.ts";
import { REGISTRY_LATEST } from "../../src/cli/update.ts";
import { HEEL_VERSION } from "../../src/version.ts";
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

function npmSays(version: string): NonNullable<CliIo["fetch"]> {
  return async (input) => {
    expect(String(input)).toBe(REGISTRY_LATEST);
    return Response.json({ name: "useheel", version });
  };
}

async function update(host: FakeHost, latest = "9.9.9") {
  const exec: string[][] = [];
  const { io, out } = personIo(host, {
    exec: async (command, args) => {
      exec.push([command, ...args]);
      return { code: 0, output: "" };
    },
    fetch: npmSays(latest),
  });
  const code = await main(["update"], io);
  expect(exec).toEqual([]);
  return { code, out };
}

describe("heel update, where heel runs as its own user", () => {
  it("runs the launcher's install through sudo when npm has a newer heel, and no npm", async () => {
    const host = withLauncher();
    host.packageDir = INSTALLED;
    const { code, out } = await update(host);
    expect(code).toBe(EXIT.ok);
    expect(host.calls).toEqual([
      { command: "/usr/bin/sudo", args: ["/usr/local/bin/heel", "install"], capture: false },
    ]);
    expect(out.stdout).toContain(
      "Updating it to 9.9.9 with /usr/local/bin/heel install, which asks for your password.",
    );
    expect(out.stderr).toBe("");
  });

  it("from npm's heel, still runs the launcher by its path, since sudo heel would run npm's", async () => {
    const host = withLauncher();
    const { out } = await update(host);
    expect(host.calls.map((call) => call.args)).toEqual([["/usr/local/bin/heel", "install"]]);
    expect(out.stderr).toBe(SAYS);
  });

  it("asks for no password when /opt/heel already has npm's newest", async () => {
    const host = withLauncher();
    host.packageDir = INSTALLED;
    const { code, out } = await update(host, HEEL_VERSION);
    expect(code).toBe(EXIT.ok);
    expect(out.stdout).toContain(`heel ${HEEL_VERSION} is the latest version.`);
    expect(host.calls).toEqual([]);
  });

  it("says the line to type without a terminal for sudo's password", async () => {
    const host = withLauncher();
    host.packageDir = INSTALLED;
    host.hasTerminal = false;
    const { out } = await update(host);
    expect(out.stdout).toContain(
      "Next  sudo heel install  moves it to the newest heel and restarts it",
    );
    expect(host.calls).toEqual([]);
  });

  it("says the update didn't finish when the install fails", async () => {
    const host = withLauncher();
    host.packageDir = INSTALLED;
    host.code = 1;
    const { code, out } = await update(host);
    expect(code).toBe(EXIT.failed);
    expect(out.stderr).toContain("The update didn't finish");
  });

  it("with no launcher yet, says sudo heel install brings this heel's version and the launcher", async () => {
    const host = new FakeHost();
    const { out } = await update(host);
    expect(out.stdout).toContain(
      `Next  sudo heel install  moves it to ${HEEL_VERSION}, this heel's version, and puts heel on your PATH`,
    );
    expect(out.stderr).toBe("");
    expect(host.calls).toEqual([]);
  });

  it("never runs a launcher your account could change", async () => {
    const host = withLauncher();
    host.file("/usr/local/bin/heel", 501, 0o755);
    await update(host);
    expect(host.calls).toEqual([]);
  });
});
