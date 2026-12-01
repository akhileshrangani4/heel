/**
 * Colour and marks for what the CLI prints for people. Only the `heel`
 * binary turns colour on, and only for a terminal without NO_COLOR, so piped
 * output and tests stay plain text. The marks (✓ ! ✗) print either way.
 */

const CODES = {
  bold: "\u001b[1m",
  dim: "\u001b[2m",
  green: "\u001b[32m",
  amber: "\u001b[33m",
  red: "\u001b[31m",
  cyan: "\u001b[36m",
  /** heel's mark: bold and inverted, black and white like the site, in any terminal theme. */
  badge: "\u001b[1;7m",
} as const;

export type Tone = keyof typeof CODES;
export type Paint = Record<Tone, (text: string) => string>;

/** Pure: one function per tone; each wraps its text in that colour, or leaves it be. */
export function paint(color: boolean): Paint {
  const tones = Object.keys(CODES) as Tone[];
  return Object.fromEntries(
    tones.map((tone) => [tone, (text: string) => wrap(text, CODES[tone], color)]),
  ) as Paint;
}

function wrap(text: string, code: string, color: boolean): string {
  if (!color || text === "") return text;
  return `${code}${text}\u001b[0m`;
}

/** Whether the binary's output gets colour: a terminal, NO_COLOR unset, TERM not dumb. */
export function wantsColor(
  isTTY: boolean | undefined,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (isTTY !== true) return false;
  if (env["NO_COLOR"] !== undefined && env["NO_COLOR"] !== "") return false;
  return env["TERM"] !== "dumb";
}

/** Pure: `text` padded to `width` columns, counting what shows, not the colour codes. */
export function pad(text: string, width: number): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape codes is the point.
  const shown = text.replace(/\u001b\[[0-9;]*m/g, "").length;
  return text + " ".repeat(Math.max(0, width - shown));
}

/** Pure: plain text broken into lines of at most `width` columns, at spaces. */
export function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else if (line === "") {
      line = word;
    } else {
      line = `${line} ${word}`;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

/** Pure: a line that says something worked, behind a green check. */
export function okLine(p: Paint, text: string): string {
  return `${p.green("✓")} ${text}`;
}

/** Pure: a line that needs a look, behind an amber mark. */
export function warnLine(p: Paint, text: string): string {
  return `${p.amber("!")} ${text}`;
}

/** Pure: a line that failed, behind a red cross. */
export function failLine(p: Paint, text: string): string {
  return `${p.red("✗")} ${text}`;
}

/** Pure: an error's `heel:` prefix, red in a terminal; scripts match the plain text. */
export function errorPrefix(p: Paint): string {
  return p.red("heel:");
}

/** Pure: a dim label and what to run or open next, indented under the line it follows. */
export function hint(p: Paint, label: string, text: string): string {
  return `  ${p.dim(label)}  ${text}`;
}

/**
 * Pure: the same columns `formatTable` (common.ts) draws, with dim headers and
 * each cell painted by `tint`. Only the text is painted, never the padding,
 * so without colour the output is byte for byte formatTable's.
 */
export function paintedTable(
  p: Paint,
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  tint: (column: number, cell: string) => Tone | null = () => null,
): string {
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...rows.map((row) => (row[i] ?? "").length)),
  );
  const line = (cells: readonly string[], color: (i: number, cell: string) => string) =>
    cells
      .map((cell, i) => color(i, cell) + " ".repeat((widths[i] ?? 0) - cell.length))
      .join("  ")
      .trimEnd();
  const head = line(
    headers.map((h) => h.toUpperCase()),
    (_, cell) => p.dim(cell),
  );
  const body = rows.map((row) =>
    line(row, (i, cell) => {
      const tone = tint(i, cell);
      if (tone === null) return cell;
      return p[tone](cell);
    }),
  );
  return `${[head, ...body].join("\n")}\n`;
}
