import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, formatTable } from "../../src/cli/common.ts";
import { usageFor } from "../../src/cli/usage.ts";
import { tempDir } from "../helpers/store.ts";
import { heelHome, run } from "./run-cli.ts";

describe("heel CLI", () => {
  it("points heel resume at the Pause page, since resuming needs a passkey", async () => {
    const result = await run(["resume"], { HEEL_HOME: heelHome() });
    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain("resuming needs your passkey");
    expect(result.stderr).toMatch(/http:\/\/localhost:\d+\/pause/);
    expect(result.stderr).toContain("heel pause list");
  });

  it("exits 64 with usage on an unknown command or flag", async () => {
    const unknownCommand = await run(["frobnicate"], {});
    expect(unknownCommand.code).toBe(EXIT.usage);
    expect(unknownCommand.stderr).toBe('heel: unknown command "frobnicate". Try heel help\n');

    // A near miss names the command it probably meant, not all 127 lines of usage.
    const typo = await run(["accounts"], {});
    expect(typo.code).toBe(EXIT.usage);
    expect(typo.stderr).toBe('heel: unknown command "accounts". Did you mean heel account?\n');

    expect((await run(["stauts"], {})).stderr).toContain("Did you mean heel status?");

    // No command at all: where heel stands and what to run next, not an error.
    const stopped = await run([], { HEEL_HOME: heelHome() });
    expect(stopped.code).toBe(EXIT.ok);
    expect(stopped.stdout).toContain("● stopped");
    expect(stopped.stdout).toContain("heel start");
    const fresh = await run([], { HEEL_HOME: join(heelHome(), "not-here") });
    expect(fresh.stdout).toContain("not set up yet");
    expect(fresh.stdout).toContain("heel init");

    const unknownFlag = await run(["agent", "add", "bot", "--nope"], { HEEL_HOME: heelHome() });
    expect(unknownFlag.code).toBe(EXIT.usage);

    const missingAlias = await run(["connect", "github"], { HEEL_HOME: heelHome() });
    expect(missingAlias.code).toBe(EXIT.usage);
    expect(missingAlias.stderr).toContain("--as");

    const badDelivery = await run(["account", "set", "notes", "--credential-delivery", "file"], {
      HEEL_HOME: heelHome(),
    });
    expect(badDelivery.code).toBe(EXIT.usage);
    expect(badDelivery.stderr).toContain("--credential-delivery is env or proxy");

    const remote = await run(
      [
        "connect",
        "mcp",
        "--as",
        "r",
        "--url",
        "https://mcp.example/mcp",
        "--credential-delivery",
        "env",
      ],
      { HEEL_HOME: heelHome() },
    );
    expect(remote.code).toBe(EXIT.usage);
    expect(remote.stderr).toContain("are for heel connect cli and local MCP servers");

    const neither = await run(["account", "set", "notes"], { HEEL_HOME: heelHome() });
    expect(neither.code).toBe(EXIT.usage);
    // The CLI runs on heel's host, and macOS refuses env delivery, so it offers it only elsewhere.
    if (process.platform === "darwin") {
      expect(neither.stderr).toContain("or at least one --credential-host <host>\n");
      expect(neither.stderr).not.toContain("--credential-delivery env\n");
    } else {
      expect(neither.stderr).toContain("--credential-host <host>, or --credential-delivery env");
    }
  });

  it("exits 78 on an invalid or missing config file", async () => {
    const home = tempDir("heel-cli-");
    writeFileSync(join(home, "heel.yaml"), "listen:\n  agent: nowhere\n");
    const invalid = await run(["agent", "list"], { HEEL_HOME: home });
    expect(invalid.code).toBe(EXIT.config);
    expect(invalid.stderr).toContain("expected host:port");

    const missing = await run(["agent", "list", "--config", join(home, "absent.yaml")], {
      HEEL_HOME: home,
    });
    expect(missing.code).toBe(EXIT.config);
    expect(missing.stderr).toContain("config file not found");
  });

  it("exits 69 when heel serve isn't running", async () => {
    const result = await run(["agent", "list"], { HEEL_HOME: heelHome() });
    expect(result.code).toBe(EXIT.unavailable);
    expect(result.stderr).toContain("isn't running");
  });
});

describe("heel help and usage errors (T10)", () => {
  it("prints one command's usage for <command> --help and heel help <command>", () => {
    expect(usageFor("agent")).toContain("heel agent workdir <name>");
    expect(usageFor("agent")).not.toContain("heel connect");
    expect(usageFor("rules")).toContain("heel rules test <cases.yaml>");
    expect(usageFor("nope")).toBeNull();
  });

  it("formats lists as aligned tables, with a hint when empty", () => {
    expect(
      formatTable(
        ["name", "owner"],
        [
          ["inbox-bot", "alice"],
          ["b", "bob"],
        ],
        "none",
      ),
    ).toBe("NAME       OWNER\ninbox-bot  alice\nb          bob\n");
    expect(formatTable(["name"], [], "No agents yet.")).toBe("No agents yet.\n");
  });
});
