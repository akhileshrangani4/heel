import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { removeOther } from "../../src/cli/install/launcher.ts";
import { LINUX, MACOS } from "../../src/cli/install/layout.ts";
import { releaseIn } from "../../src/cli/install/version.ts";
import { REGISTRY_LATEST } from "../../src/cli/update.ts";
import { HEEL_VERSION } from "../../src/version.ts";
import { FakeMachine } from "./fake-machine.ts";
import { install } from "./install-helpers.ts";

/**
 * `sudo heel install` run again: from the heel on the PATH, it moves the
 * install to npm's newest; from any other heel, it installs that heel, but
 * never an older one than the install has.
 */

const INSTALLED = "/opt/heel/lib/node_modules/useheel";
const NVM = "/Users/avi/.nvm/versions/node/v26.14.0/lib/node_modules/useheel";
const PACKAGE_JSON = `${INSTALLED}/package.json`;

async function installed(): Promise<FakeMachine> {
  const machine = new FakeMachine();
  expect((await install(["--yes"], machine.system())).code).toBe(EXIT.ok);
  machine.calls = [];
  return machine;
}

describe("sudo heel install from the heel on the PATH", () => {
  it("moves the install to npm's newest heel and restarts heel", async () => {
    const machine = await installed();
    machine.latest = JSON.stringify({ name: "useheel", version: "99.0.0" });
    const again = await install(["--yes"], machine.system({ packageDir: INSTALLED }));
    expect(again.code).toBe(EXIT.ok);
    expect(machine.fetched).toContain(REGISTRY_LATEST);
    expect(machine.ran("useheel@99.0.0")).toBe(true);
    expect(machine.files.get(PACKAGE_JSON)?.text).toContain("99.0.0");
    expect(again.stdout).toContain(`✓ Moved heel in /opt/heel from ${HEEL_VERSION} to 99.0.0`);
    expect(again.stdout).toContain("✓ Restarted heel");
    expect(again.stdout).not.toContain("This heel is the one in");
  });

  it("changes nothing when it's already npm's newest", async () => {
    const machine = await installed();
    const again = await install(["--yes"], machine.system({ packageDir: INSTALLED }));
    expect(again.stdout).toContain("is up to date. Nothing changed.");
    expect(machine.ran("npm")).toBe(false);
  });

  it("keeps the heel it has, and says so, when npm can't say what's newest", async () => {
    for (const latest of [null, "<html>", JSON.stringify({ version: "file:/tmp/heel.tgz" })]) {
      const machine = await installed();
      machine.latest = latest;
      const again = await install(["--yes"], machine.system({ packageDir: INSTALLED }));
      expect(again.code).toBe(EXIT.ok);
      expect(again.stdout).toContain(
        `! Couldn't ask npm for the newest heel, so heel in /opt/heel stays at ${HEEL_VERSION}.`,
      );
      expect(machine.ran("npm")).toBe(false);
    }
  });

  it("puts nothing but a plain release in useheel@…", () => {
    expect(releaseIn('{"name":"useheel","version":"0.3.1","dist":{}}')).toBe("0.3.1");
    for (const version of ["file:/tmp/x.tgz", "0.3.1 --prefix /tmp", "0.3.1-rc.1", "latest", ""]) {
      expect(releaseIn(JSON.stringify({ version }))).toBeNull();
    }
    expect(releaseIn(null)).toBeNull();
  });
});

describe("sudo heel install from another heel", () => {
  it("installs itself without asking npm, and says which heel ran it and how to remove it", async () => {
    const machine = new FakeMachine();
    const result = await install(["--yes"], machine.system());
    expect(machine.fetched).not.toContain(REGISTRY_LATEST);
    expect(machine.files.get(PACKAGE_JSON)?.text).toContain(HEEL_VERSION);
    expect(result.stdout).toContain(
      `! This heel is the one in ${NVM}. Remove it, so heel runs /usr/local/bin/heel, which only root can change: npm rm -g useheel`,
    );
  });

  it("refuses to move the install back to an older heel, and names the heel to run", async () => {
    const machine = await installed();
    machine.file(PACKAGE_JSON, JSON.stringify({ version: "99.0.0" }), 0, 0o644);
    const older = await install(["--yes"], machine.system());
    expect(older.code).toBe(EXIT.failed);
    expect(older.stderr).toContain(
      `heel in /opt/heel is 99.0.0, newer than this heel (${HEEL_VERSION}), and heel install never moves it back. Run the heel on your PATH instead: sudo /usr/local/bin/heel install`,
    );
    expect(machine.calls.every((call) => /dscl$|launchctl$/.test(call[0] ?? ""))).toBe(true);
    expect(machine.files.get(PACKAGE_JSON)?.text).toContain("99.0.0");
  });

  it("is removed with npm, unless npm keeps its commands where the launcher is", () => {
    for (const layout of [MACOS, LINUX]) {
      expect(removeOther(NVM, layout)).toBe("npm rm -g useheel");
      expect(removeOther("/opt/homebrew/lib/node_modules/useheel", layout)).toBe(
        "npm rm -g useheel",
      );
      // npm's uninstall there would delete /usr/local/bin/heel, the launcher, too.
      expect(removeOther("/usr/local/lib/node_modules/useheel", layout)).toBe(
        "sudo rm -rf /usr/local/lib/node_modules/useheel",
      );
      expect(removeOther(INSTALLED, layout)).toBeNull();
      expect(removeOther("/Users/avi/code/heel", layout)).toBeNull();
    }
  });
});
