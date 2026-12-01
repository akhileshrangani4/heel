import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { MontyWorker } from "../../src/codemode/monty.ts";
import { runScript } from "../../src/codemode/run.ts";
import { accountModule } from "../../src/codemode/stubs.ts";
import { oneRule, pipelineHarness } from "../helpers/pipeline.ts";

/** Every string of up to five quotes, backslashes, line breaks and letters. */
function tricky(): string[] {
  let level = [""];
  const all: string[] = [];
  for (let length = 1; length <= 5; length++) {
    level = level.flatMap((s) => ['"', "\\", "\n", "a"].map((c) => s + c));
    all.push(...level);
  }
  return all;
}

/** Descriptions a remote MCP server could send, keyed by the tool that sends each. */
const DESCRIPTIONS: Record<string, string> = {
  ends_in_quote: 'Lists "projects"',
  triple_quotes: 'Closes early """ or not',
  def_on_new_line: 'Lists.\n"""\ndef x():\n    pass\n"""',
  backslashes: "C:\\path\\ and \\N{x} \\u12 ends in \\",
  controls: "a\u0000b\rc\u2028d\u202ee",
  ...Object.fromEntries(tricky().map((text, i) => [`t${i}`, text])),
};

const TOOLS = Object.entries(DESCRIPTIONS).map(([name, description]) => ({
  name,
  description,
  inputSchema: { type: "object" },
}));

/** A Python 3 to parse the stubs with: `python3`, or `python` where that is its name (Windows). */
const PYTHON = ["python3", "python"].find(
  (name) => spawnSync(name, ["-c", "import sys; sys.exit(sys.version_info[0] != 3)"]).status === 0,
);

/** Each function in the stubs, with its docstring, as Python reads them. */
const READ_BACK = [
  "import ast, json, sys",
  "tree = ast.parse(sys.stdin.buffer.read())",
  "defs = [n for n in tree.body if isinstance(n, ast.FunctionDef)]",
  "print(json.dumps({n.name: ast.get_docstring(n, clean=False) for n in defs}))",
].join("\n");

describe("a tool's description in the stubs", () => {
  const stubs = accountModule("remote", TOOLS)?.stubs ?? "";
  const lines = stubs.split("\n");

  // Every CI runner ships a Python 3; a Windows machine might not.
  it.skipIf(PYTHON === undefined && process.platform === "win32")(
    "is valid Python that reads back as exactly the description, and adds no function",
    () => {
      const read = spawnSync(PYTHON ?? "python3", ["-c", READ_BACK], {
        input: stubs,
        encoding: "utf8",
      });
      expect(read.stderr).toBe("");
      expect(JSON.parse(read.stdout)).toEqual(DESCRIPTIONS);
    },
  );

  it("stays on its docstring's line, so a line break can't start a def", () => {
    const defs = lines.filter((line) => line.startsWith("def "));
    expect(defs.map((line) => line.slice(4, line.indexOf("(")))).toEqual(Object.keys(DESCRIPTIONS));
    expect(lines.filter((line) => line.startsWith("    "))).toHaveLength(defs.length);
  });

  it("escapes control characters, line separators and bidi controls as quoteName does", () => {
    expect(stubs).toContain('    """a\\u0000b\\rc\\u2028d\\u202ee"""\n');
    expect(["\u0000", "\r", "\u2028", "\u202e"].filter((c) => stubs.includes(c))).toEqual([]);
  });

  it("keeps a quote plain unless it could end the docstring", () => {
    expect(stubs).toContain('    """Lists "projects\\""""\n');
  });

  it("still type-checks and runs, calling the tool", async () => {
    const h = pipelineHarness({ owner: oneRule('{ tool: "ends_in_quote" }') });
    // The harness's `github` account stands in for a remote MCP server.
    const module = accountModule("github", TOOLS);
    if (module === null) throw new Error("no module");
    const result = await runScript({
      code: "import github\ngithub.ends_in_quote()",
      agent: h.agent,
      modules: [{ ...module, account: "github" }],
      pipeline: h.pipeline,
      worker: new MontyWorker(),
      limits: {},
    });
    expect(result).toMatchObject({ status: "completed", calls: [{ decision: "allow" }] });
    expect(h.provider.executed[0]?.tool).toBe("ends_in_quote");
  });
});
