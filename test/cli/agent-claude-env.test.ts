import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CliIo } from "../../src/cli/common.ts";
import { EXIT } from "../../src/cli/common.ts";
import { tempDir } from "../helpers/store.ts";
import { heelHome, run, serveIn } from "./run-cli.ts";

/**
 * `--client claude-code` puts heel run's HEEL_TOKEN and HEEL_URL in Claude
 * Code's settings beside the MCP entry, and rotate and revoke keep them on
 * the same agent's live token, or take them out.
 */

const TOKEN = /heel_[A-Za-z0-9_-]{43}/;

function settingsEnv(path: string): Record<string, string> {
  const settings = JSON.parse(readFileSync(path, "utf8")) as { env?: Record<string, string> };
  return settings.env ?? {};
}

/** A `claude` that records each call and adds whatever it's given. */
function fakeClaude(code = 0, output = "Added HTTP MCP server heel") {
  const calls: string[][] = [];
  const exec: NonNullable<CliIo["exec"]> = async (command, args) => {
    calls.push([command, ...args]);
    return { code, output };
  };
  return { exec, calls };
}

/** The bearer token the last `claude mcp add` was given. */
function mcpToken(calls: string[][]): string | undefined {
  const add = calls.findLast((call) => call[2] === "add");
  return /Bearer (\S+)$/.exec(add?.[10] ?? "")?.[1];
}

async function setup() {
  const home = heelHome();
  await serveIn(home);
  const settings = join(tempDir("heel-claude-"), "settings.json");
  const cli = (argv: string[], exec?: CliIo["exec"]) =>
    run(argv, { HEEL_HOME: home }, [], exec, undefined, settings);
  return { settings, cli };
}

describe("heel agent --client claude-code and heel run's variables", () => {
  it("add sets the MCP entry's token and the agent plane in Claude Code's settings, never on screen", async () => {
    const { settings, cli } = await setup();
    writeFileSync(settings, JSON.stringify({ model: "opus", env: { DEBUG: "1" } }));
    const claude = fakeClaude();
    const added = await cli(["agent", "add", "coder", "--client", "claude-code"], claude.exec);
    expect(added.code).toBe(EXIT.ok);
    expect(added.stdout).not.toMatch(TOKEN);
    expect(added.stdout).toContain("Set HEEL_TOKEN and HEEL_URL (http://127.0.0.1:0) for heel run");
    expect(added.stdout).toContain('reach heel as "coder"');
    expect(added.stdout).toContain("  Token    in Claude Code's config, not shown\n");
    const env = settingsEnv(settings);
    expect(env).toEqual({
      DEBUG: "1",
      HEEL_TOKEN: mcpToken(claude.calls),
      HEEL_URL: "http://127.0.0.1:0",
    });
    expect(JSON.parse(readFileSync(settings, "utf8")).model).toBe("opus");
  });

  it("add replaces a token that was already there, and says so without showing either", async () => {
    const { settings, cli } = await setup();
    const stale = `heel_${"s".repeat(43)}`;
    writeFileSync(settings, JSON.stringify({ env: { HEEL_TOKEN: stale } }));
    const claude = fakeClaude();
    const added = await cli(["agent", "add", "coder", "--client", "claude-code"], claude.exec);
    expect(added.stdout).toContain("It replaced a HEEL_TOKEN heel doesn't know");
    expect(added.stdout).not.toContain(stale);
    expect(added.stdout).not.toMatch(TOKEN);
    expect(settingsEnv(settings)["HEEL_TOKEN"]).toBe(mcpToken(claude.calls));
  });

  it("add leaves the settings alone when Claude Code didn't take the MCP entry", async () => {
    const { settings, cli } = await setup();
    writeFileSync(settings, JSON.stringify({ env: { HEEL_TOKEN: "heel_mine" } }));
    const exists = fakeClaude(1, "MCP server heel already exists in user config");
    const clash = await cli(["agent", "add", "coder", "--client", "claude-code"], exists.exec);
    expect(clash.stdout).toContain("heel couldn't add itself to Claude Code");
    // The token is printed, with what to put in the settings by hand.
    const token = /^ {2}Token +(heel_\S+)$/m.exec(clash.stdout)?.[1];
    expect(clash.stdout).toContain(`"HEEL_TOKEN": "${token}"`);
    expect(clash.stdout).toContain('"HEEL_URL": "http://127.0.0.1:0"');
    expect(settingsEnv(settings)).toEqual({ HEEL_TOKEN: "heel_mine" });
  });

  it("refuses to touch settings it can't read, and says how to retry", async () => {
    const { settings, cli } = await setup();
    writeFileSync(settings, "{ broken");
    const added = await cli(
      ["agent", "add", "coder", "--client", "claude-code"],
      fakeClaude().exec,
    );
    expect(added.code).toBe(EXIT.ok);
    expect(added.stdout).toContain("heel couldn't set HEEL_TOKEN and HEEL_URL for heel run");
    expect(added.stdout).toContain("heel agent rotate coder --client claude-code");
    expect(added.stdout).not.toMatch(TOKEN);
    expect(readFileSync(settings, "utf8")).toBe("{ broken");
  });

  it("rotate --client claude-code swaps the new token into both places", async () => {
    const { settings, cli } = await setup();
    const claude = fakeClaude();
    await cli(["agent", "add", "coder", "--client", "claude-code"], claude.exec);
    const first = settingsEnv(settings)["HEEL_TOKEN"];
    const rotated = await cli(["agent", "rotate", "coder", "--client", "claude-code"], claude.exec);
    expect(rotated.stdout).not.toMatch(TOKEN);
    // Its own old token, so nothing to warn about.
    expect(rotated.stdout).not.toContain("It replaced");
    const second = settingsEnv(settings)["HEEL_TOKEN"];
    expect(second).not.toBe(first);
    expect(second).toBe(mcpToken(claude.calls));
  });

  it("rotate --client claude-code onto another agent names the agent it replaced", async () => {
    const { settings, cli } = await setup();
    const claude = fakeClaude();
    await cli(["agent", "add", "coder", "--client", "claude-code"], claude.exec);
    await cli(["agent", "add", "reviewer"]);
    const moved = await cli(
      ["agent", "rotate", "reviewer", "--client", "claude-code"],
      claude.exec,
    );
    expect(moved.stdout).toContain('It replaced the token of "coder"');
    expect(moved.stdout).toContain('reach heel as "reviewer"');
    expect(settingsEnv(settings)["HEEL_TOKEN"]).toBe(mcpToken(claude.calls));
  });

  it("rotate without it takes this agent's dead token out, and leaves another agent's", async () => {
    const { settings, cli } = await setup();
    const claude = fakeClaude();
    await cli(["agent", "add", "coder", "--client", "claude-code"], claude.exec);
    await cli(["agent", "add", "other"]);

    const others = await cli(["agent", "rotate", "other"]);
    expect(others.stdout).not.toContain("Claude Code's settings");
    expect(settingsEnv(settings)["HEEL_TOKEN"]).toBe(mcpToken(claude.calls));

    const rotated = await cli(["agent", "rotate", "coder"]);
    expect(rotated.stdout).toContain("Removed HEEL_TOKEN and HEEL_URL from Claude Code's settings");
    expect(rotated.stdout).toContain("they held its old token");
    expect(rotated.stdout).toContain("heel agent rotate coder --client claude-code");
    expect(settingsEnv(settings)).toEqual({});
  });

  it("revoke takes the revoked token out; rename leaves it, since the token still works", async () => {
    const { settings, cli } = await setup();
    const claude = fakeClaude();
    await cli(["agent", "add", "coder", "--client", "claude-code"], claude.exec);
    const before = settingsEnv(settings);

    const renamed = await cli(["agent", "rename", "coder", "laptop-coder"]);
    expect(renamed.code).toBe(EXIT.ok);
    expect(settingsEnv(settings)).toEqual(before);

    const revoked = await cli(["agent", "revoke", "laptop-coder"]);
    expect(revoked.code).toBe(EXIT.ok);
    expect(revoked.stdout).toContain("they held its revoked token");
    expect(settingsEnv(settings)).toEqual({});
  });

  it("revoke leaves a token heel doesn't know", async () => {
    const { settings, cli } = await setup();
    const unknown = `heel_${"u".repeat(43)}`;
    writeFileSync(settings, JSON.stringify({ env: { HEEL_TOKEN: unknown, HEEL_URL: "x" } }));
    await cli(["agent", "add", "coder"]);
    const revoked = await cli(["agent", "revoke", "coder"]);
    expect(revoked.stdout).toMatch(
      /^✓ Revoked agent "coder"\. Its next call is refused\.\n {2}On {2}heel at .+\n$/,
    );
    expect(settingsEnv(settings)).toEqual({ HEEL_TOKEN: unknown, HEEL_URL: "x" });
  });
});
