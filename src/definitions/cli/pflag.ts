import type { CliFlagValue } from "../../core/call.ts";
import type { CommandTable, FlagDef, ParseResult } from "./cobra.ts";
import type { FlagSet, IndexedCommand } from "./cobra-index.ts";

type Occurrence = { readonly flag: FlagDef; readonly value: string | true };

interface FlagParseState {
  readonly occurrences: Occurrence[];
  readonly positionals: string[];
  argsLenAtDash?: number;
  /** pflag hit an undefined `-h` or `--help` and stopped (ErrHelp). */
  helpRequested: boolean;
}

/**
 * pflag's `FlagSet.Parse` over the flags of the command cobra resolved
 * (see `cobra.ts`); each quirk below is pflag's.
 */
export function parseFlags(
  table: CommandTable,
  command: IndexedCommand,
  args: readonly string[],
): ParseResult {
  const flags = command.runFlags;
  const interspersed = command.def.interspersed !== false;
  const state: FlagParseState = { occurrences: [], positionals: [], helpRequested: false };
  let i = 0;
  while (i < args.length && !state.helpRequested) {
    const s = args[i] as string;
    i += 1;
    if (s.length < 2 || !s.startsWith("-")) {
      if (!interspersed) {
        state.positionals.push(s, ...args.slice(i));
        break;
      }
      state.positionals.push(s);
      continue;
    }
    if (s === "--") {
      state.argsLenAtDash = state.positionals.length;
      state.positionals.push(...args.slice(i));
      break;
    }
    const step = parseFlagArg(table, flags, s, args, i, state);
    if (typeof step !== "number") return step;
    i = step;
  }
  return collect(command.path, state);
}

function parseFlagArg(
  table: CommandTable,
  flags: FlagSet,
  s: string,
  args: readonly string[],
  next: number,
  state: FlagParseState,
): number | ParseResult {
  if (s.startsWith("--")) return parseLongArg(table, flags, s, args, next, state);
  return parseShortArg(flags, s, args, next, state);
}

/** Returns the index of the next unread argument, or a failure. */
function parseLongArg(
  table: CommandTable,
  flags: FlagSet,
  s: string,
  args: readonly string[],
  next: number,
  state: FlagParseState,
): number | ParseResult {
  const body = s.slice(2);
  if (body === "" || body.startsWith("-") || body.startsWith("=")) {
    return { ok: false, code: "bad_flag_syntax", message: `bad flag syntax: ${s}` };
  }
  const eq = body.indexOf("=");
  const name = flagName(body, eq);
  const flag = flags.long.get(normalize(table, name));
  if (flag === undefined) {
    if (name === "help") {
      state.helpRequested = true;
      return next;
    }
    return { ok: false, code: "unknown_flag", message: `unknown flag: --${name}` };
  }
  if (eq !== -1) return record(state, flag, body.slice(eq + 1), next);
  if (flag[2] !== "value") return record(state, flag, true, next);
  if (next < args.length) return record(state, flag, args[next] as string, next + 1);
  return { ok: false, code: "missing_value", message: `flag needs an argument: ${s}` };
}

/** A cluster of shorthands such as `-it` or `-nprod`. */
function parseShortArg(
  flags: FlagSet,
  s: string,
  args: readonly string[],
  next: number,
  state: FlagParseState,
): number | ParseResult {
  let shorthands = s.slice(1);
  let i = next;
  while (shorthands.length > 0) {
    // pflag ignores Go test flags (`-test.v`) entirely.
    if (shorthands.startsWith("test.")) return i;
    const c = shorthands[0] as string;
    const flag = flags.short.get(c);
    if (flag === undefined) {
      if (c === "h") {
        state.helpRequested = true;
        return i;
      }
      return {
        ok: false,
        code: "unknown_flag",
        message: `unknown shorthand flag: '${c}' in -${shorthands}`,
      };
    }
    let value: string | true;
    let rest = shorthands.slice(1);
    if (shorthands.length > 2 && shorthands[1] === "=") {
      value = shorthands.slice(2);
      rest = "";
    } else if (flag[2] !== "value") {
      value = true;
    } else if (shorthands.length > 1) {
      value = shorthands.slice(1);
      rest = "";
    } else if (i < args.length) {
      value = args[i] as string;
      i += 1;
    } else {
      return {
        ok: false,
        code: "missing_value",
        message: `flag needs an argument: '${c}' in -${shorthands}`,
      };
    }
    const recorded = record(state, flag, value, i);
    if (typeof recorded !== "number") return recorded;
    shorthands = rest;
  }
  return i;
}

function record(
  state: FlagParseState,
  flag: FlagDef,
  value: string | true,
  next: number,
): number | ParseResult {
  if (flag[2] === "bool" && value !== true && parseGoBool(value) === undefined) {
    return {
      ok: false,
      code: "invalid_bool",
      message: `invalid argument "${value}" for --${flag[0]}`,
    };
  }
  state.occurrences.push({ flag, value });
  return next;
}

function collect(path: readonly string[], state: FlagParseState): ParseResult {
  const grouped = new Map<string, Occurrence[]>();
  for (const occurrence of state.occurrences) {
    const name = occurrence.flag[0];
    grouped.set(name, [...(grouped.get(name) ?? []), occurrence]);
  }
  const flags: Record<string, CliFlagValue> = {};
  for (const [name, occurrences] of grouped) flags[name] = flagValue(occurrences);
  const help = state.helpRequested || flags["help"] === true;
  return {
    ok: true,
    args: {
      path,
      flags,
      positionals: state.positionals,
      ...(state.argsLenAtDash !== undefined && { argsLenAtDash: state.argsLenAtDash }),
      help,
    },
  };
}

function flagValue(occurrences: readonly Occurrence[]): CliFlagValue {
  const last = occurrences[occurrences.length - 1] as Occurrence;
  if (last.flag[2] === "bool") {
    if (last.value === true || parseGoBool(last.value) === true) return true;
    return "false";
  }
  if (occurrences.length === 1) return last.value;
  return occurrences.map(({ value }) => occurrenceText(value));
}

function occurrenceText(value: string | true): string {
  if (value === true) return "";
  return value;
}

function flagName(body: string, eq: number): string {
  if (eq === -1) return body;
  return body.slice(0, eq);
}

/** Go's strconv.ParseBool, which pflag uses for bool flags. */
function parseGoBool(value: string): boolean | undefined {
  if (["1", "t", "T", "true", "TRUE", "True"].includes(value)) return true;
  if (["0", "f", "F", "false", "FALSE", "False"].includes(value)) return false;
  return undefined;
}

export function normalize(table: CommandTable, name: string): string {
  if (table.normalizeUnderscores) return name.replaceAll("_", "-");
  return name;
}
