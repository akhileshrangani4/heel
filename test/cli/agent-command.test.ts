import { realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addToClient } from "../../src/cli/clients.ts";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import { agentMcpUrl } from "../../src/gateway/mcp-url.ts";
import { tempDir } from "../helpers/store.ts";
import { heelHome, run, serveIn } from "./run-cli.ts";

describe("agentMcpUrl", () => {
  it("builds the MCP URL from the agent listen address, on the direct tools until code mode", () => {
    expect(agentMcpUrl({ host: "127.0.0.1", port: 7300 })).toBe("http://127.0.0.1:7300/mcp");
    expect(agentMcpUrl({ host: "::1", port: 7300 })).toBe("http://[::1]:7300/mcp");
  });

  it("names localhost for a wildcard listen address, and the public URL when there is one", () => {
    expect(agentMcpUrl({ host: "0.0.0.0", port: 7300 })).toBe("http://localhost:7300/mcp");
    expect(agentMcpUrl({ host: "::", port: 7300 })).toBe("http://localhost:7300/mcp");
    expect(
      agentMcpUrl({ host: "0.0.0.0", port: 7300 }, new URL("https://agents.example.com")),
    ).toBe("https://agents.example.com/mcp");
    expect(agentMcpUrl({ host: "0.0.0.0", port: 7300 }, new URL("https://example.com/heel"))).toBe(
      "https://example.com/heel/mcp",
    );
  });
});

describe("heel CLI", () => {
  it("prints the command that adds heel to an agent app, for every project", () => {
    expect(addToClient("claude-code", "http://127.0.0.1:7300/mcp", "heel_x")).toContain(
      'claude mcp add --scope user --transport http heel "http://127.0.0.1:7300/mcp" --header "Authorization: Bearer heel_x"',
    );
    const codex = addToClient("codex", "http://127.0.0.1:7300/mcp", "heel_x");
    expect(codex).toContain("export HEEL_TOKEN=heel_x");
    expect(codex).toContain(
      'codex mcp add heel --url "http://127.0.0.1:7300/mcp" --bearer-token-env-var HEEL_TOKEN',
    );
  });

  it("agent add --client claude-code puts the token in Claude Code, never on the screen", async () => {
    const home = heelHome();
    await serveIn(home);
    const status = await run(["status"], { HEEL_HOME: home });
    expect(status.stdout).toContain(
      "No passkey yet, so nobody can approve: heel user enroll owner",
    );
    expect(status.stdout).toMatch(/ {2}Code mode {2}(checking…|ready)\n/);
    const calls: string[][] = [];
    const exec: NonNullable<CliIo["exec"]> = async (command, args) => {
      calls.push([command, ...args]);
      return { code: 0, output: "Added HTTP MCP server heel" };
    };
    const added = await run(
      ["agent", "add", "setup-bot", "--client", "claude-code"],
      { HEEL_HOME: home },
      [],
      exec,
    );
    expect(added.code).toBe(EXIT.ok);
    expect(added.stdout).not.toMatch(/heel_[A-Za-z0-9_-]{8}/);
    expect(added.stdout).toContain("Added heel to Claude Code for every project");
    expect(calls).toHaveLength(1);
    const [command, ...args] = calls[0] ?? [];
    expect(command).toBe("claude");
    expect(args.slice(0, 8)).toEqual([
      "mcp",
      "add",
      "--scope",
      "user",
      "--transport",
      "http",
      "heel",
      "http://127.0.0.1:0/mcp",
    ]);
    const header = args[9] ?? "";
    expect(header).toMatch(/^Authorization: Bearer heel_\S+$/);

    // Rotating with --client swaps the entry: the old one out, the new token in.
    calls.length = 0;
    const rotated = await run(
      ["agent", "rotate", "setup-bot", "--client", "claude-code"],
      { HEEL_HOME: home },
      [],
      exec,
    );
    expect(rotated.code).toBe(EXIT.ok);
    expect(rotated.stdout).not.toMatch(/heel_[A-Za-z0-9_-]{8}/);
    expect(calls.map((c) => c.slice(0, 3).join(" "))).toEqual([
      "claude mcp remove",
      "claude mcp add",
    ]);
    expect(calls[1]?.[10]).not.toBe(header);

    const wrong = await run(["agent", "add", "x", "--client", "vim"], { HEEL_HOME: home });
    expect(wrong.code).not.toBe(EXIT.ok);
    expect(wrong.stderr).toContain("--client is one of claude-code, codex");
  });

  it("agent add --client falls back to printing the command, so the token isn't lost", async () => {
    const home = heelHome();
    await serveIn(home);
    // No program runner (tests, an embedding): print the command.
    const printed = await run(["agent", "add", "a1", "--client", "claude-code"], {
      HEEL_HOME: home,
    });
    const token = /^ {2}Token +(heel_\S+)$/m.exec(printed.stdout)?.[1];
    expect(token).toBeDefined();
    expect(printed.stdout).toContain(`--header "Authorization: Bearer ${token}"`);

    // Claude Code already has a heel entry: say how to replace it, and keep the token.
    const exists: NonNullable<CliIo["exec"]> = async () => ({
      code: 1,
      output: "MCP server heel already exists in user config",
    });
    const clash = await run(
      ["agent", "add", "a2", "--client", "claude-code"],
      { HEEL_HOME: home },
      [],
      exists,
    );
    expect(clash.stdout).toContain(
      "heel couldn't add itself to Claude Code (MCP server heel already exists",
    );
    expect(clash.stdout).toContain("heel agent rotate a2 --client claude-code");
    expect(clash.stdout).toMatch(/^ {2}Token +heel_\S+$/m);

    // claude isn't installed.
    const missing: NonNullable<CliIo["exec"]> = async () => ({ code: 127, output: "" });
    const none = await run(
      ["agent", "add", "a3", "--client", "claude-code"],
      { HEEL_HOME: home },
      [],
      missing,
    );
    expect(none.stdout).toContain("the claude command isn't on this PATH");
    expect(none.stdout).toMatch(/^ {2}Token +heel_\S+$/m);

    // Codex reads its token from a variable heel can't set: always printed, never run.
    const never: NonNullable<CliIo["exec"]> = async () => {
      throw new Error("codex must not be run");
    };
    const codex = await run(
      ["agent", "add", "a4", "--client", "codex"],
      { HEEL_HOME: home },
      [],
      never,
    );
    expect(codex.code).toBe(EXIT.ok);
    expect(codex.stdout).toContain("export HEEL_TOKEN=heel_");
  });

  it("agent add prints a working token once, with the agent plane's MCP URL", async () => {
    const home = heelHome();
    const { agentUrl } = await serveIn(home);

    const added = await run(["agent", "add", "inbox-bot"], { HEEL_HOME: home });
    expect(added.code).toBe(EXIT.ok);
    const token = /^ {2}Token +(heel_\S+)$/m.exec(added.stdout)?.[1];
    expect(token).toBeDefined();
    expect(added.stdout).toContain("  MCP URL  http://127.0.0.1:0/mcp\n");

    const call = await fetch(`${agentUrl}/mcp`, { headers: { authorization: `Bearer ${token}` } });
    // The token is accepted (not 401): code mode answers, and a bare GET isn't an MCP request.
    expect(call.status).toBe(405);

    const duplicate = await run(["agent", "add", "inbox-bot"], { HEEL_HOME: home });
    expect(duplicate.code).toBe(EXIT.failed);

    const listed = await run(["agent", "list"], { HEEL_HOME: home });
    // A table by default, with names; --json for scripts.
    expect(listed.stdout).toMatch(
      /^NAME\s+OWNER\s+STATUS\s+TOKEN EXPIRES \(UTC\)\s+ADDED \(UTC\)\ninbox-bot\s+owner\s+active\s+\d{4}-\d\d-\d\d /,
    );
    expect(listed.stdout).not.toContain(token);
    const json = await run(["agent", "list", "--json"], { HEEL_HOME: home });
    expect(JSON.parse(json.stdout)).toMatchObject([{ name: "inbox-bot", owner: "owner" }]);
    expect(json.stdout).not.toContain(token);
  });

  it("agent workdir lists with no directories, sets them, and clears only with --clear", async () => {
    const home = heelHome();
    await serveIn(home);
    const env = { HEEL_HOME: home };
    await run(["agent", "add", "coder"], env);
    // Outside heel's home, which can't be a work root; stored resolved (macOS's /tmp is a link).
    const a = realpathSync(tempDir("heel-root-"));
    const b = realpathSync(tempDir("heel-root-"));

    const none = await run(["agent", "workdir", "coder"], env);
    expect(none.code).toBe(EXIT.ok);
    expect(none.stdout).toBe(
      '! "coder" has no workdirs, so heel run refuses its commands\n' +
        "  Next  heel agent workdir coder <dir>\n",
    );

    const set = await run(["agent", "workdir", "coder", a, `${b}/`], env);
    expect(set.code).toBe(EXIT.ok);
    expect(set.stdout).toMatch(
      new RegExp(`^✓ "coder" may run commands in:\n  ${a}\n  ${b}\n  On  heel at .+\n$`),
    );

    // Listing doesn't change them.
    const listed = await run(["agent", "workdir", "coder"], env);
    expect(listed.stdout).toBe(`"coder" may run commands in:\n  ${a}\n  ${b}\n`);

    const cleared = await run(["agent", "workdir", "coder", "--clear"], env);
    expect(cleared.code).toBe(EXIT.ok);
    expect(cleared.stdout).toContain('"coder" has no workdirs');
    expect((await run(["agent", "workdir", "coder"], env)).stdout).toContain("has no workdirs");

    const both = await run(["agent", "workdir", "coder", a, "--clear"], env);
    expect(both.code).toBe(EXIT.usage);
    expect(both.stderr).toContain("give either directories or --clear");
    const elsewhere = await run(["agent", "rotate", "coder", "--clear"], env);
    expect(elsewhere.code).toBe(EXIT.usage);

    const unknown = await run(["agent", "workdir", "nobody"], env);
    expect(unknown.code).toBe(EXIT.failed);
    expect(unknown.stderr).toContain('no agent named "nobody"');

    const missing = await run(["agent", "workdir", "coder", join(a, "absent")], env);
    expect(missing.code).toBe(EXIT.failed);
    expect(missing.stderr).toContain("it doesn't exist");

    await run(["agent", "revoke", "coder"], env);
    const revoked = await run(["agent", "workdir", "coder"], env);
    expect(revoked.code).toBe(EXIT.failed);
    expect(revoked.stderr).toContain('agent "coder" is revoked');

    // A refusal is one plain line, without heel's code; scripts use the exit code.
    const refused = await run(["agent", "revoke", "nobody"], env);
    expect(refused.code).toBe(EXIT.failed);
    expect(refused.stderr).toBe('heel: no agent named "nobody"\n');
  });
});
