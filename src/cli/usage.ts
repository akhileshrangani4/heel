import { type Paint, pad, paint } from "./style.ts";
import { ACCOUNT_COMMANDS } from "./usage-accounts.ts";
import { type CommandHelp, HEEL_COMMANDS, type Row } from "./usage-heel.ts";

/**
 * `heel help <command>` and `heel <command> --help`: a line on what it
 * does, its usage, a few examples, then its flags, one short line each
 * (clig.dev). The words are in usage-heel.ts and usage-accounts.ts.
 */

const COMMANDS: Readonly<Record<string, CommandHelp>> = { ...HEEL_COMMANDS, ...ACCOUNT_COMMANDS };

/** Usage lines wider than this put their why on the next line. */
const USAGE_COLUMN = 44;

function helpOf(command: string): CommandHelp | null {
  if (!Object.hasOwn(COMMANDS, command)) return null;
  return COMMANDS[command] ?? null;
}

/** Pure: rows as two aligned columns, the first in `tone`, the why dim. */
function rows(list: readonly Row[], tone: (text: string) => string, p: Paint): string[] {
  const width = Math.min(Math.max(...list.map(([what]) => what.length)), USAGE_COLUMN) + 3;
  return list.flatMap(([what, why]) => {
    if (why === "") return [`    ${tone(what)}`];
    if (what.length + 3 > width)
      return [`    ${tone(what)}`, `    ${" ".repeat(width)}${p.dim(why)}`];
    return [`    ${pad(tone(what), width)}${p.dim(why)}`];
  });
}

function examples(list: readonly Row[], p: Paint): string[] {
  return list.flatMap(([run, why]) => {
    const line = `    ${p.dim("$")} ${run}`;
    if (why === "") return [line];
    return [line, `      ${p.dim(why)}`];
  });
}

function section(title: string, lines: readonly string[], p: Paint): string[] {
  if (lines.length === 0) return [];
  return ["", `  ${p.bold(title)}`, ...lines];
}

/** Pure: one command's usage lines alone, for after a usage error; null for no such command. */
export function usageLines(command: string, p: Paint = paint(false)): string | null {
  const help = helpOf(command);
  if (help === null) return null;
  const lines = section(
    "Usage",
    rows(help.usage, (t) => t, p),
    p,
  );
  lines.push("", `  ${p.dim("Examples and flags:")} heel help ${command}`, "");
  return `${lines.join("\n")}\n`;
}

/** Pure: the whole help for one command, or null when there is no such command. */
export function usageFor(command: string, p: Paint = paint(false)): string | null {
  const help = helpOf(command);
  if (help === null) return null;
  const lines = [
    "",
    `  ${p.bold(`heel ${command}`)}  ${p.dim(help.summary)}`,
    ...section(
      "Usage",
      rows(help.usage, (t) => t, p),
      p,
    ),
    ...section("Examples", examples(help.examples, p), p),
    ...section("Flags", rows(help.flags, p.cyan, p), p),
    ...section("Environment", rows(help.env ?? [], p.cyan, p), p),
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/** The edit table's first row and column: the distance from an empty string. */
function fromEmpty(i: number, j: number): number {
  if (i === 0) return j;
  if (j === 0) return i;
  return 0;
}

function substitution(x: string | undefined, y: string | undefined): number {
  if (x === y) return 0;
  return 1;
}

/** Pure: edit distance where swapping two neighbouring letters is one edit, for "did you mean". */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => fromEmpty(i, j)),
  );
  const at = (i: number, j: number): number => d[i]?.[j] ?? 0;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = substitution(a[i - 1], b[j - 1]);
      let best = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, at(i - 2, j - 2) + 1);
      }
      (d[i] as number[])[j] = best;
    }
  }
  return at(a.length, b.length);
}

/** The listed command a mistyped one most likely meant (`accounts` → `account`), or null. */
export function nearestCommand(typed: string): string | null {
  let best: { name: string; d: number } | null = null;
  for (const name of Object.keys(COMMANDS)) {
    const d = distance(typed, name);
    if (d <= 2 && (best === null || d < best.d)) best = { name, d };
  }
  return best?.name ?? null;
}
