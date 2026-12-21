import { adminAddress, adminCall } from "../admin/client.ts";
import type { AdminMethod, AdminRequestOf, AdminResults } from "../admin/protocol.ts";
import { loadConfig, resolveConfigSource } from "../config/load.ts";
import type { HeelConfig } from "../config/resolve.ts";
import type { KeyCheck } from "../vault/key-check.ts";
import type { Host } from "./escalate/host.ts";
import type { HiddenAnswer } from "./hidden-input.ts";
import type { InstallSystem } from "./install/system.ts";
import type { WindowsSystem } from "./install/windows/system.ts";
import { hint, type Paint, paint, paintedTable, statusTone, type Tone } from "./style.ts";

/** Exit codes, from sysexits(3). */
export const EXIT = {
  ok: 0,
  /** heel answered and refused the request, or a `heel rules test` case failed. */
  failed: 1,
  usage: 64,
  /** The rules files or a cases file are invalid. */
  dataErr: 65,
  /** heel isn't running, or (for `serve`) another heel already owns the admin socket. */
  unavailable: 69,
  /** heel.yaml is missing or invalid. */
  config: 78,
} as const;

export interface CliIo {
  env: Readonly<Record<string, string | undefined>>;
  /** Colour on heel's own screens. Only the `heel` binary sets it, for a terminal (style.ts). */
  color?: boolean;
  stdin: AsyncIterable<string | Buffer>;
  stdout: { write(text: string): unknown };
  /** isTTY: whether stderr, too, is a terminal; colour reaches it only then. */
  stderr: { write(text: string): unknown; isTTY?: boolean };
  /** HTTP for commands that call out (`heel rules draft`); the global `fetch` when absent. */
  fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  /** The current directory; `process.cwd()` when absent. */
  cwd?: () => string;
  /**
   * Runs another program, without a shell (`heel agent add --client` adding heel to
   * Claude Code). Only the `heel` binary passes one; when absent, heel prints the
   * command instead, so no test can ever change a real app's config.
   */
  exec?: ExecFn;
  /**
   * Claude Code's user settings file, where `--client claude-code` puts heel
   * run's HEEL_TOKEN and HEEL_URL. Only the `heel` binary passes one, so no
   * test can change the real file; when absent, heel leaves the settings alone.
   */
  claudeSettings?: string;
  checkKey?: CheckKeyFn;
  /**
   * Asks for a key without echoing it. The `heel` binary passes one only when
   * stdin is a terminal; when absent, `--credential-stdin` reads stdin to its end.
   */
  askSecret?: (prompt: string) => Promise<HiddenAnswer>;
  /** Asks a yes or no question, no by default. The `heel` binary passes one only when stdin is a terminal. */
  askYes?: (question: string) => Promise<boolean>;
  /**
   * The machine, for `sudo heel install` (install/system.ts). Only the `heel`
   * binary passes one; when absent, heel install refuses, so no test can install.
   */
  install?: InstallSystem;
  /** The machine, for `heel install` on Windows (install/windows). Only the `heel` binary on Windows passes one. */
  windowsInstall?: WindowsSystem;
  /**
   * This machine, for reaching a heel that runs as its own user through sudo
   * (src/cli/escalate). Only the `heel` binary passes one; when absent, every
   * command runs in this process, so no test can run sudo.
   */
  host?: Host;
}

/**
 * Checks a pasted key with its service before `heel connect` stores it.
 * Only the `heel` binary passes one, so tests never reach a
 * real API; when absent, keys are stored unchecked.
 */
export type CheckKeyFn = (provider: string, key: string) => Promise<KeyCheck>;

/**
 * A program's exit code and its stdout and stderr together. Code 127: not
 * installed. `stdout` alone, when it's there, is for output a caller parses:
 * a program that logs to stderr would break JSON read from `output`.
 */
export type ExecFn = (
  command: string,
  args: readonly string[],
) => Promise<{ code: number; output: string; stdout?: string }>;

export class UsageError extends Error {
  override readonly name = "UsageError";
}

export class RefusedError extends Error {
  override readonly name = "RefusedError";
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/** The `--config <file>` flag every command accepts. */
export const CONFIG_OPTION = { config: { type: "string" } } as const;

/** Runs a parseArgs call, turning node:util's ERR_PARSE_ARGS_* errors into usage errors. */
export function parseOrUsage<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof TypeError && /^ERR_PARSE_ARGS/.test(String(Reflect.get(error, "code")))) {
      throw new UsageError(error.message);
    }
    throw error;
  }
}

export function configFrom(io: CliIo, configFlag: string | undefined): HeelConfig {
  const loaded = loadConfig(resolveConfigSource(io.env, configFlag));
  if (loaded.ok) return loaded.config;
  if (loaded.code === "invalid_yaml") throw new ConfigError(`invalid config:\n${loaded.message}`);
  throw new ConfigError(loaded.message);
}

/** Pure: which heel this is, by its home and address. */
export function heelAt(config: Pick<HeelConfig, "home" | "publicUrl">): string {
  return `heel at ${config.home} (${config.publicUrl.origin})`;
}

/**
 * Pure: which heel a command changed, under the line saying what it did, so
 * a change never lands on another heel unnoticed.
 */
export function changedHeel(p: Paint, config: Pick<HeelConfig, "home" | "publicUrl">): string {
  return hint(p, "On", heelAt(config));
}

export function onePositional(positionals: string[], what: string): string {
  const [value, ...extra] = positionals;
  if (value === undefined) throw new UsageError(`missing ${what}`);
  if (extra.length > 0) throw new UsageError(`unexpected argument "${extra[0]}"`);
  return value;
}

/** Colour for what goes to stderr: only when stderr, too, is a terminal. */
export function stderrPaint(io: CliIo): Paint {
  return paint(io.color === true && io.stderr.isTTY === true);
}

/** `--json`: the list commands print JSON instead of a table, for scripts. */
export const JSON_OPTION = { json: { type: "boolean" } } as const;

/** How a table looks in colour: dim headers, and a tone for any cell (status words). */
export interface TableStyle {
  p: Paint;
  cell?: (text: string, column: number) => string;
}

const PLAIN_TABLE: TableStyle = { p: paint(false) };

/**
 * Pure: rows as aligned columns under upper-case headers, or `empty` when
 * there are none. Widths come from the plain text, so colour never skews them.
 */
export function formatTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  empty: string,
  style: TableStyle = PLAIN_TABLE,
): string {
  if (rows.length === 0) return `${empty}\n`;
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...rows.map((row) => (row[i] ?? "").length)),
  );
  const line = (cells: readonly string[], tone: (text: string, column: number) => string) =>
    cells
      .map((cell, i) => tone(cell, i) + " ".repeat(Math.max(0, (widths[i] ?? 0) - cell.length)))
      .join("  ")
      .trimEnd();
  const head = line(
    headers.map((h) => h.toUpperCase()),
    (text) => style.p.dim(text),
  );
  const body = rows.map((row) => line(row, style.cell ?? ((text) => text)));
  return `${[head, ...body].join("\n")}\n`;
}

/** Pure: an ISO time as `YYYY-MM-DD HH:MM` UTC, short enough for a table. */
export function shortTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return "";
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/**
 * Sends one admin request; a refusal becomes a RefusedError carrying heel's
 * message. Its code stays out: scripts branch on the exit code.
 */
export async function admin<M extends AdminMethod>(
  config: HeelConfig,
  request: AdminRequestOf<M>,
): Promise<AdminResults[M]> {
  const response = await adminCall(adminAddress(config), request);
  if (!response.ok) throw new RefusedError(response.error.message);
  return response.result;
}

/**
 * A list command's output: the admin result as JSON with --json, else a table
 * of its rows. A table with `tint` gets dim headers and painted cells in a terminal.
 */
export function printList<T>(
  io: CliIo,
  json: boolean | undefined,
  listed: readonly T[],
  table: {
    headers: string[];
    row: (item: T) => string[];
    empty: string;
    /** Each cell's tone, for lists that colour by their own rules. */
    tint?: (column: number, cell: string) => Tone | null;
    /** The columns holding a status word, coloured in a terminal. */
    statusColumns?: readonly number[];
  },
): number {
  if (json === true) {
    io.stdout.write(`${JSON.stringify(listed, null, 2)}\n`);
    return EXIT.ok;
  }
  const p = paint(io.color === true);
  const rows = listed.map(table.row);
  if (table.tint !== undefined && rows.length > 0) {
    io.stdout.write(paintedTable(p, table.headers, rows, table.tint));
    return EXIT.ok;
  }
  const columns = table.statusColumns ?? [];
  const cell = (text: string, column: number) => {
    if (columns.includes(column)) return statusTone(p, text);
    return text;
  };
  io.stdout.write(formatTable(table.headers, rows, table.empty, { p, cell }));
  return EXIT.ok;
}

/**
 * The key `--credential-stdin` takes: asked for with hidden input in a
 * terminal, else read from the pipe. Never echoed, logged or put in an error.
 */
export async function readCredential(
  io: CliIo,
  what: { name: string; flag: string } = { name: "key", flag: "--credential-stdin" },
): Promise<string> {
  let text: string;
  if (io.askSecret === undefined) {
    text = await readAll(io.stdin);
  } else {
    const answer = await io.askSecret(`Paste the ${what.name} (it won't show), then press Enter: `);
    if (!answer.ok) throw new RefusedError(answer.message);
    text = answer.value;
  }
  const value = text.replace(/\r?\n$/, "");
  if (value === "") throw new UsageError(`${what.flag} read nothing from stdin`);
  return value;
}

export async function readAll(stdin: AsyncIterable<string | Buffer>): Promise<string> {
  let text = "";
  for await (const chunk of stdin) text += chunkText(chunk);
  return text;
}

function chunkText(chunk: string | Buffer): string {
  if (typeof chunk === "string") return chunk;
  return chunk.toString("utf8");
}

/** `--credential-delivery env|proxy`, or null when it wasn't given. */
export function deliveryFlag(value: string | undefined): "env" | "proxy" | null {
  if (value === undefined) return null;
  if (value === "env" || value === "proxy") return value;
  throw new UsageError("--credential-delivery is env or proxy");
}
