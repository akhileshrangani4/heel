import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CliIo } from "../../src/cli/common.ts";
import { EXIT } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { tempDir } from "../helpers/store.ts";
import { childOf, FakeHost, inProcessChild, personIo } from "./fake-host.ts";
import { heelHome, serveIn } from "./run-cli.ts";

/**
 * `heel agent add|rotate|revoke` where heel runs as its own user: heel's
 * user issues the token and hands it back over a pipe, and the person's own
 * process puts it in their app and their Claude Code settings.
 */

const TOKEN = /heel_[A-Za-z0-9_-]{43}/;

function settingsEnv(path: string): Record<string, string> {
  return (JSON.parse(readFileSync(path, "utf8")) as { env?: Record<string, string> }).env ?? {};
}

async function setup() {
  const home = heelHome();
  await serveIn(home);
  const dir = tempDir("heel-person-");
  const settings = join(dir, "settings.json");
  const childSettings = join(tempDir("heel-own-user-"), "settings.json");
  const childApps: string[][] = [];
  const personApps: string[][] = [];
  const host = new FakeHost();
  host.child = inProcessChild(home, childSettings, childApps);
  const exec: NonNullable<CliIo["exec"]> = async (command, args) => {
    personApps.push([command, ...args]);
    return { code: 0, output: "Added HTTP MCP server heel" };
  };
  const cli = async (argv: string[]) => {
    const { io, out } = personIo(host, { exec, claudeSettings: settings });
    const code = await main(argv, io);
    return { code, ...out };
  };
  return { host, settings, childSettings, childApps, personApps, cli };
}

/** The bearer token the person's last `claude mcp add` was given. */
function mcpToken(calls: string[][]): string | undefined {
  const add = calls.findLast((call) => call[2] === "add");
  return /Bearer (\S+)$/.exec(add?.[10] ?? "")?.[1];
}

describe("heel agent through heel's own user", () => {
  it("I-83: add --client puts the token in the person's Claude Code, from the person's process alone", async () => {
    const t = await setup();
    const added = await t.cli(["agent", "add", "coder", "--client", "claude-code"]);
    expect(added.code).toBe(EXIT.ok);
    const child = childOf(t.host.calls[0]?.args ?? []);
    expect(child.argv).toEqual(["agent", "add", "--json", "--", "coder"]);
    expect(t.host.calls[0]?.capture).toBe(true);
    expect(t.childApps).toEqual([]);
    expect(existsSync(t.childSettings)).toBe(false);
    const token = mcpToken(t.personApps);
    expect(token).toMatch(TOKEN);
    expect(settingsEnv(t.settings)["HEEL_TOKEN"]).toBe(token);
    expect(added.stdout).not.toMatch(TOKEN);
    expect(added.stdout).toContain('Added agent "coder"');
    expect(added.stdout).toContain("Added heel to Claude Code for every project");
    expect(added.stdout).toMatch(/On {2}heel at .+ \(http:\/\/localhost:7301\)/);
  });

  it("I-83: rotate and revoke tell heel's user whose token the settings hold, by its hash, and clear it there", async () => {
    const t = await setup();
    await t.cli(["agent", "add", "coder", "--client", "claude-code"]);
    const first = settingsEnv(t.settings)["HEEL_TOKEN"];
    const rotated = await t.cli(["agent", "rotate", "coder", "--client", "claude-code"]);
    expect(rotated.code).toBe(EXIT.ok);
    const second = settingsEnv(t.settings)["HEEL_TOKEN"];
    expect(second).toMatch(TOKEN);
    expect(second).not.toBe(first);
    const revoked = await t.cli(["agent", "revoke", "coder"]);
    expect(revoked.stdout).toContain("Removed HEEL_TOKEN and HEEL_URL from Claude Code's settings");
    const child = childOf(t.host.calls.at(-1)?.args ?? []);
    expect(child.argv.slice(0, 4)).toEqual(["agent", "revoke", "--json", "--held-token-hash"]);
    expect(child.argv[4]).toMatch(/^[0-9a-f]{64}$/);
    expect(child.argv.slice(5)).toEqual(["--", "coder"]);
    expect(child.argv.join(" ")).not.toMatch(TOKEN);
    expect(settingsEnv(t.settings)).toEqual({});
    expect(t.childApps).toEqual([]);
    expect(existsSync(t.childSettings)).toBe(false);
  });

  it("I-83: refuses --client as root, which would set up root's app through the person's links", async () => {
    const t = await setup();
    t.host.uid = 0;
    const added = await t.cli(["agent", "add", "coder", "--client", "claude-code"]);
    expect(added.code).toBe(EXIT.failed);
    expect(added.stderr).toContain("run this without sudo");
    expect(t.host.calls).toEqual([]);
    expect(t.personApps).toEqual([]);
    expect(existsSync(t.settings)).toBe(false);
  });

  it("checks the person's flags before asking for a password", async () => {
    const t = await setup();
    expect((await t.cli(["agent", "add", "coder", "--client", "vscode"])).code).toBe(EXIT.usage);
    expect((await t.cli(["agent", "revoke", "coder", "--client", "codex"])).code).toBe(EXIT.usage);
    expect(t.host.calls).toEqual([]);
  });

  it("checks heel's user runs the same heel before changing anything, and names the fix", async () => {
    const t = await setup();
    t.host.version = "0.0.1";
    const added = await t.cli(["agent", "rotate", "coder", "--client", "claude-code"]);
    expect(added.code).toBe(EXIT.failed);
    expect(added.stderr).toContain("heel in /opt/heel is 0.0.1");
    expect(added.stderr).toContain("Bring them together first: sudo heel install");
    // An older heel than the install's is the wrong one to type: heel install never moves it back.
    t.host.version = "99.0.0";
    const older = await t.cli(["agent", "rotate", "coder", "--client", "claude-code"]);
    expect(older.code).toBe(EXIT.failed);
    expect(older.stderr).toContain(
      "Run it with /usr/local/bin/heel, the heel sudo heel install put on your PATH",
    );
    expect(t.host.calls).toEqual([]);
  });

  it("shows a change it can't read as it came, token and all, so nothing is lost", async () => {
    const t = await setup();
    const token = `heel_${"t".repeat(43)}`;
    t.host.child = async () => ({ code: 0, stdout: `✓ Added agent "coder"\n  Token  ${token}\n` });
    writeFileSync(t.settings, "{}");
    const added = await t.cli(["agent", "add", "coder", "--client", "claude-code"]);
    expect(added.code).toBe(EXIT.failed);
    expect(added.stdout).toContain(token);
    expect(added.stderr).toContain("nothing was added to your app");
    expect(t.personApps).toEqual([]);
  });

  it("keeps words after -- as words, never flags for heel's user", async () => {
    const t = await setup();
    await t.cli(["agent", "add", "--", "--expires=never"]);
    expect(childOf(t.host.calls[0]?.args ?? []).argv).toEqual([
      "agent",
      "add",
      "--json",
      "--",
      "--expires=never",
    ]);
  });

  it("leaves JSON the person asked for as heel's user printed it", async () => {
    const t = await setup();
    await t.cli(["agent", "add", "bot", "--json"]);
    expect(t.host.calls[0]?.capture).toBe(false);
    expect(childOf(t.host.calls[0]?.args ?? []).argv).toEqual(["agent", "add", "bot", "--json"]);
  });
});
