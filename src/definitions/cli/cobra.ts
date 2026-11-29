/**
 * Resolves argv the way cobra and pflag do, against a generated command
 * table. gh and kubectl are both cobra programs, so heel finds the verb with
 * the algorithm the binary itself runs:
 * any other reading would let an argv that heel sees as one command run as
 * another. Flags before the verb, flag values that look like verbs, aliases
 * and `--` all resolve exactly as cobra resolves them, and anything the table
 * doesn't know (an unknown flag, command or alias) is a parse failure rather
 * than a guess.
 *
 * The emulation follows cobra's `Command.Find` (stripFlags, argsMinusFirstX,
 * findNext) and pflag's `FlagSet.Parse` (in `pflag.ts`); each quirk is theirs.
 */
import type { CliFlagValue } from "../../core/call.ts";
import type { Failure } from "../../util/result.ts";
import {
  type FlagSet,
  type IndexedCommand,
  type IndexedTable,
  indexTable,
  lookup,
} from "./cobra-index.ts";
import { normalize, parseFlags } from "./pflag.ts";

/** A bool takes no value; `optional` takes one only as `--flag=value`; `value` needs one. */
export type FlagKind = "bool" | "value" | "optional";

/** `[long name, single-letter shorthand or "", kind]`. */
export type FlagDef = readonly [long: string, short: string, kind: FlagKind];

export interface CommandDef {
  /** Other names cobra resolves to this command. */
  readonly aliases?: readonly string[];
  /** Flags that exist only on this command. */
  readonly local?: readonly FlagDef[];
  /** Flags this command defines for itself and every command below it. */
  readonly persistent?: readonly FlagDef[];
  /** A positional argument ends flag parsing (pflag `SetInterspersed(false)`). */
  readonly interspersed?: false;
  /** cobra passes the arguments through unparsed, so heel can't see the flags. */
  readonly rawArgs?: true;
}

export interface CommandTable {
  readonly cli: string;
  /** The binary version the table was generated from. */
  readonly version: string;
  /** kubectl reads `--all_namespaces` as `--all-namespaces`; gh doesn't. */
  readonly normalizeUnderscores: boolean;
  /**
   * cobra's default `-h/--help` flag: it exists only once a command has been
   * resolved, so it's unknown while cobra walks the path. gh instead defines
   * `--help` itself, as a persistent flag on the root.
   */
  readonly defaultHelpFlag: boolean;
  /** Keyed by the space-joined canonical path below the root; "" is the root. */
  readonly commands: Readonly<Record<string, CommandDef>>;
}

export interface ParsedArgs {
  /** Canonical command names below the root, e.g. ["pr", "merge"], whichever alias was typed. */
  readonly path: readonly string[];
  /**
   * Flags by long name. A bool holds `true` or `"false"` (its last value); a
   * flag given once holds its value (`true` for an optional flag given bare);
   * a flag given more than once holds every value in order, "" for a bare one.
   */
  readonly flags: Readonly<Record<string, CliFlagValue>>;
  readonly positionals: readonly string[];
  /** How many positionals came before a bare `--` (pflag's ArgsLenAtDash). */
  readonly argsLenAtDash?: number;
  /** The program would print help and run nothing. */
  readonly help: boolean;
}

export type ParseFailureReason =
  | "unknown_command"
  | "unknown_flag"
  | "missing_value"
  | "bad_flag_syntax"
  | "invalid_bool"
  | "raw_args";

export type ParseResult =
  | { readonly ok: true; readonly args: ParsedArgs }
  | Failure<ParseFailureReason>;

/** Parses `args` (everything after the program name) against `table`. */
export function parseCobraArgs(table: CommandTable, args: readonly string[]): ParseResult {
  const index = indexTable(table);
  const root = lookup(index, "");
  const { command, rest } = findCommand(index, root, args);
  if (command.def.rawArgs === true) {
    return {
      ok: false,
      code: "raw_args",
      message: `${commandName(table, command)} takes its arguments unparsed`,
    };
  }
  const parsed = parseFlags(table, command, rest);
  if (!parsed.ok) return parsed;
  if (parsed.args.help) return parsed;
  if (command.children.size > 0 && parsed.args.positionals.length > 0) {
    // A leftover word under a command with subcommands names a command the
    // table doesn't have: an alias, extension, plugin or hidden command.
    return {
      ok: false,
      code: "unknown_command",
      message: `unknown command "${parsed.args.positionals[0]}" for "${commandName(table, command)}"`,
    };
  }
  return parsed;
}

/** cobra's `Command.Find`: walks subcommand names, skipping flags and their values. */
function findCommand(
  index: IndexedTable,
  start: IndexedCommand,
  args: readonly string[],
): { command: IndexedCommand; rest: readonly string[] } {
  let command = start;
  let rest = args;
  for (;;) {
    const words = stripFlags(rest, command.findFlags, index.table);
    const next = words[0];
    if (next === undefined) return { command, rest };
    const childKey = command.children.get(next);
    if (childKey === undefined) return { command, rest };
    rest = argsMinusFirstX(rest, next, command.findFlags, index.table);
    command = lookup(index, childKey);
  }
}

/** The words cobra considers as subcommand names: non-flags that aren't flag values. */
function stripFlags(args: readonly string[], flags: FlagSet, table: CommandTable): string[] {
  const commands: string[] = [];
  let i = 0;
  while (i < args.length) {
    const s = args[i] as string;
    i += 1;
    if (s === "--") break;
    if (takesNextArg(s, flags, table)) {
      // cobra stops when at most the flag's value is left.
      if (args.length - i <= 1) break;
      i += 1;
      continue;
    }
    if (s !== "" && !s.startsWith("-")) commands.push(s);
  }
  return commands;
}

/** `args` without the first `x` that is neither a flag nor a flag's value. */
function argsMinusFirstX(
  args: readonly string[],
  x: string,
  flags: FlagSet,
  table: CommandTable,
): readonly string[] {
  for (let pos = 0; pos < args.length; pos += 1) {
    const s = args[pos] as string;
    if (s === "--") break;
    if (takesNextArg(s, flags, table)) {
      pos += 1;
      continue;
    }
    if (!s.startsWith("-") && s === x) return [...args.slice(0, pos), ...args.slice(pos + 1)];
  }
  return args;
}

/**
 * cobra's test for "`s` is a flag whose value is the next argument". An
 * unknown flag counts as one: cobra can't tell, so it skips the next word.
 */
function takesNextArg(s: string, flags: FlagSet, table: CommandTable): boolean {
  if (s.includes("=")) return false;
  if (s.startsWith("--")) return !hasNoOptDefault(flags.long.get(normalize(table, s.slice(2))));
  if (s.startsWith("-") && s.length === 2) return !hasNoOptDefault(flags.short.get(s.slice(1)));
  return false;
}

function hasNoOptDefault(flag: FlagDef | undefined): boolean {
  return flag !== undefined && flag[2] !== "value";
}

function commandName(table: CommandTable, command: IndexedCommand): string {
  return [table.cli, ...command.path].join(" ");
}
