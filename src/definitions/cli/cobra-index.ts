/**
 * A command table indexed for `cobra.ts`, built once per table: each
 * command's children by name and alias, and the flags cobra knows while
 * walking through it and when it runs.
 */
import type { CommandDef, CommandTable, FlagDef } from "./cobra.ts";

export interface FlagSet {
  readonly long: ReadonlyMap<string, FlagDef>;
  readonly short: ReadonlyMap<string, FlagDef>;
}

export interface IndexedCommand {
  readonly path: readonly string[];
  readonly def: CommandDef;
  /** Child names and aliases → child key, in table order (cobra's findNext). */
  readonly children: ReadonlyMap<string, string>;
  /** Flags cobra knows while resolving the path through this command. */
  readonly findFlags: FlagSet;
  /** Flags when this is the command that runs. */
  readonly runFlags: FlagSet;
}

export interface IndexedTable {
  readonly table: CommandTable;
  readonly commands: ReadonlyMap<string, IndexedCommand>;
}

const indexes = new WeakMap<CommandTable, IndexedTable>();

export function lookup(index: IndexedTable, key: string): IndexedCommand {
  const command = index.commands.get(key);
  if (command === undefined) throw new Error(`${index.table.cli} table has no command "${key}"`);
  return command;
}

/** Builds (once per table) the child maps and per-command flag sets. */
export function indexTable(table: CommandTable): IndexedTable {
  const cached = indexes.get(table);
  if (cached !== undefined) return cached;
  const keys = Object.keys(table.commands);
  if (!keys.includes("")) throw new Error(`${table.cli} table has no root command`);
  const commands = new Map<string, IndexedCommand>();
  for (const key of keys) {
    const def = table.commands[key] as CommandDef;
    const path = commandPath(key);
    // Nearest first: cobra merges the command's own flags, then each
    // ancestor's persistent flags walking up, and an earlier name shadows a
    // later one.
    const inherited = ancestorKeys(path)
      .reverse()
      .flatMap((ancestor) => {
        const ancestorDef = table.commands[ancestor];
        if (ancestorDef === undefined) {
          throw new Error(`${table.cli} table has "${key}" but not its parent "${ancestor}"`);
        }
        return ancestorDef.persistent ?? [];
      });
    const findFlags = flagSet(table, key, [
      ...(def.local ?? []),
      ...(def.persistent ?? []),
      ...inherited,
    ]);
    const runFlags = withDefaultHelp(table, findFlags);
    commands.set(key, { path, def, children: childMap(table, path), findFlags, runFlags });
  }
  const index: IndexedTable = { table, commands };
  indexes.set(table, index);
  return index;
}

function commandPath(key: string): string[] {
  if (key === "") return [];
  return key.split(" ");
}

function ancestorKeys(path: readonly string[]): string[] {
  return path.map((_, depth) => path.slice(0, depth).join(" "));
}

function childMap(table: CommandTable, path: readonly string[]): Map<string, string> {
  const children = new Map<string, string>();
  for (const [key, def] of Object.entries(table.commands)) {
    const childPath = commandPath(key);
    if (childPath.length !== path.length + 1) continue;
    if (!path.every((segment, i) => childPath[i] === segment)) continue;
    const name = childPath[path.length] as string;
    for (const word of [name, ...(def.aliases ?? [])]) {
      if (!children.has(word)) children.set(word, key);
    }
  }
  return children;
}

/** cobra's InitDefaultHelpFlag: `-h/--help`, or just `--help` when `-h` is taken. */
function withDefaultHelp(table: CommandTable, flags: FlagSet): FlagSet {
  if (!table.defaultHelpFlag) return flags;
  if (flags.long.has("help")) return flags;
  if (flags.short.has("h")) {
    const help: FlagDef = ["help", "", "bool"];
    return { long: new Map(flags.long).set("help", help), short: flags.short };
  }
  const help: FlagDef = ["help", "h", "bool"];
  return {
    long: new Map(flags.long).set("help", help),
    short: new Map(flags.short).set("h", help),
  };
}

function flagSet(table: CommandTable, key: string, defs: readonly FlagDef[]): FlagSet {
  const long = new Map<string, FlagDef>();
  const short = new Map<string, FlagDef>();
  for (const def of defs) {
    const [name, shorthand] = def;
    if (long.has(name)) continue;
    long.set(name, def);
    if (shorthand === "") continue;
    if (short.has(shorthand)) throw new Error(`${table.cli} "${key}" defines -${shorthand} twice`);
    short.set(shorthand, def);
  }
  return { long, short };
}
