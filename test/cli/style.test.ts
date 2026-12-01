import { describe, expect, it } from "vitest";
import { formatTable } from "../../src/cli/common.ts";
import { formatCaseResults } from "../../src/cli/rules-report.ts";
import { failLine, okLine, paint, paintedTable, warnLine } from "../../src/cli/style.ts";

const HEADERS = ["alias", "provider", "status", "credential"];
const ROWS = [
  ["gh-work", "github", "ready", ""],
  ["slack-work", "slack", "reconnect required", "env"],
  ["x", "", "", ""],
];
const tint = (column: number) => {
  if (column === 2) return "green" as const;
  return null;
};

describe("the CLI's marks and painted tables", () => {
  it("draws formatTable's exact bytes without colour, trailing empty cells included", () => {
    expect(paintedTable(paint(false), HEADERS, ROWS, tint)).toBe(
      formatTable(HEADERS, ROWS, "none"),
    );
  });

  it("with colour, dims the headers and paints only the cell text, never its padding", () => {
    const table = paintedTable(paint(true), HEADERS, ROWS, tint);
    expect(table).toContain("\u001b[2mALIAS\u001b[0m");
    expect(table).toContain("github    \u001b[32mready\u001b[0m\n");
    expect(table).toContain("\u001b[32mreconnect required\u001b[0m  env\n");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping the escape codes is the point.
    expect(table.replace(/\u001b\[[0-9;]*m/g, "")).toBe(formatTable(HEADERS, ROWS, "none"));
  });

  it("prints the marks either way; only their colour needs a terminal", () => {
    const plain = paint(false);
    expect(okLine(plain, "Connected")).toBe("✓ Connected");
    expect(warnLine(plain, "Look")).toBe("! Look");
    expect(failLine(plain, "Broke")).toBe("✗ Broke");
    expect(okLine(paint(true), "Connected")).toBe("\u001b[32m✓\u001b[0m Connected");
  });

  it("colours a failed count red only when something failed", () => {
    const pass = { outcome: "pass", name: "a", actual: "allow" } as const;
    expect(formatCaseResults([pass], paint(true))).toContain("0 failed\n");
    const fail = { outcome: "fail", name: "b", expected: "ask", actual: "allow" } as const;
    expect(formatCaseResults([fail], paint(true))).toContain("\u001b[31m1 failed\u001b[0m");
  });
});
