import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type CliIo, EXIT, formatTable } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { paint, statusTone } from "../../src/cli/style.ts";
import { usageFor, usageLines } from "../../src/cli/usage.ts";
import { heelHome, run } from "./run-cli.ts";

/** The `--flag` names a command file's parseArgs takes. */
function parsedFlags(file: string): string[] {
  const source = readFileSync(
    new URL(`../../src/cli/commands/${file}.ts`, import.meta.url),
    "utf8",
  );
  const names = [...source.matchAll(/^\s+"?([a-z][a-z-]*)"?: \{ type: "(?:string|boolean)"/gm)];
  return names.map((m) => `--${m[1]}`);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape codes is the point.
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

describe("heel help <command>", () => {
  it("documents every flag each command parses", () => {
    const files: Record<string, string> = {
      agent: "agent",
      account: "account",
      connect: "connect",
      audit: "audit",
      pause: "pause",
      init: "init",
      install: "install",
      run: "run",
      // serve.ts holds four commands: each flag it parses is in one of their helps.
      "serve start restart logs": "serve",
    };
    expect(parsedFlags("connect").length).toBeGreaterThan(15);
    for (const [commands, file] of Object.entries(files)) {
      const help = commands
        .split(" ")
        .map((command) => usageFor(command) ?? "")
        .join("");
      for (const flag of parsedFlags(file)) expect(help, `${commands} ${flag}`).toContain(flag);
    }
    for (const command of ["serve", "start", "restart"]) {
      expect(usageFor(command), command).toContain("--as-me");
    }
  });

  it("has usage, examples and flags, one short line each", () => {
    const help = usageFor("agent") ?? "";
    expect(help).toContain("  Usage\n");
    expect(help).toContain("  Examples\n    $ heel agent add claude-code --client claude-code\n");
    expect(help).toContain("  Flags\n");
    for (const line of help.split("\n")) expect(line.length).toBeLessThanOrEqual(90);
  });

  it("after a usage error, shows only the usage lines and where the rest is", async () => {
    const result = await run(["agent", "frob"], { HEEL_HOME: heelHome() });
    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain('heel: unknown agent subcommand "frob"\n');
    expect(result.stderr).toContain("heel agent add <name>");
    expect(result.stderr).toContain("Examples and flags: heel help agent");
    expect(result.stderr).not.toContain("--expires");
    expect(usageLines("nope")).toBeNull();
  });

  it("colours help only when asked, without changing the words", () => {
    const coloured = usageFor("connect", paint(true)) ?? "";
    expect(coloured).toContain("\u001b[");
    expect(plain(coloured)).toBe(usageFor("connect"));
  });
});

describe("colour on stderr", () => {
  async function inTerminal(argv: string[], stderrIsTTY: boolean) {
    let stdout = "";
    let stderr = "";
    const io: CliIo = {
      env: {},
      color: true,
      stdin: (async function* () {})(),
      stdout: { write: (text) => (stdout += text) },
      stderr: { write: (text) => (stderr += text), isTTY: stderrIsTTY },
    };
    const code = await main(argv, io);
    return { code, stdout, stderr };
  }

  it("colours an error only when stderr is a terminal too", async () => {
    const piped = await inTerminal(["agent", "add", "--frob"], false);
    expect(piped.code).toBe(EXIT.usage);
    expect(piped.stderr).toMatch(/^heel: /);
    expect(piped.stderr).not.toContain("\u001b[");
    const terminal = await inTerminal(["agent", "add", "--frob"], true);
    expect(terminal.stderr).toContain("\u001b[31mheel:");
    const help = await inTerminal(["help", "agent"], false);
    expect(help.stdout).toContain("\u001b[");
  });
});

describe("tables in colour", () => {
  it("dims headers and colours status words, keeping the columns lined up", () => {
    const rows = [
      ["inbox-bot", "active"],
      ["old", "revoked 2026-01-01 10:00"],
    ];
    const p = paint(true);
    const coloured = formatTable(["name", "status"], rows, "none", {
      p,
      cell: (text, column) => {
        if (column === 1) return statusTone(p, text);
        return text;
      },
    });
    expect(coloured).toContain("\u001b[2mNAME");
    expect(coloured).toContain("\u001b[32mactive");
    expect(coloured).toContain("\u001b[31mrevoked");
    expect(plain(coloured)).toBe(formatTable(["name", "status"], rows, "none"));
  });
});
