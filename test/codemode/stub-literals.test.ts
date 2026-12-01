import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { accountModule } from "../../src/codemode/stubs.ts";

const RAW = ["\u007f", "\u0085", " ", " ", "‮", "⁦"];

const KINDS = ["plain", "a b", "c\u0085d", "e‮f", "g⁦h", "del\u007f", 'say "hi"\n\\'];
const MODE = "x y";

const TOOLS = [
  {
    name: "pick",
    inputSchema: {
      type: "object",
      properties: { kind: { enum: KINDS }, mode: { const: MODE } },
    },
  },
];

const PYTHON = ["python3", "python"].find(
  (name) => spawnSync(name, ["-c", "import sys; sys.exit(sys.version_info[0] != 3)"]).status === 0,
);
const noPythonOnWindows = PYTHON === undefined && process.platform === "win32";

const PRINT_LITERALS = [
  "import ast, json, sys",
  "tree = ast.parse(sys.stdin.buffer.read())",
  "def values(node): return [n.value for n in ast.walk(node) if isinstance(n, ast.Constant)]",
  "defs = [n for n in tree.body if isinstance(n, ast.FunctionDef)]",
  "print(json.dumps({a.arg: values(a.annotation) for d in defs for a in d.args.kwonlyargs}))",
].join("\n");

describe("an enum or const value from a remote server, in the stubs", () => {
  const stubs = accountModule("remote", TOOLS)?.stubs ?? "";

  it.skipIf(noPythonOnWindows)("is valid Python that reads back as exactly the value", () => {
    const read = spawnSync(PYTHON ?? "python3", ["-c", PRINT_LITERALS], {
      input: stubs,
      encoding: "utf8",
    });
    expect(read.stderr).toBe("");
    expect(JSON.parse(read.stdout)).toEqual({ kind: KINDS, mode: [MODE] });
  });

  it("escapes DEL, C1 controls, line separators and bidi controls as quoteName does", () => {
    expect(stubs).toContain(
      'kind: Literal["plain", "a\\u2028b", "c\\u0085d", "e\\u202ef", "g\\u2066h", "del\\u007f", "say \\"hi\\"\\n\\\\"]',
    );
    expect(stubs).toContain('mode: Literal["x\\u2029y"]');
    expect(RAW.filter((c) => stubs.includes(c))).toEqual([]);
  });
});
