/**
 * Checks for `pnpm gen:cli-tables` that a built gh table kept the flags heel
 * depends on: every flag a help page lists as inherited, and `-R/--repo`
 * wherever gh adds it.
 */
import type { CommandDef, CommandTable, FlagDef } from "../../src/definitions/cli/cobra.ts";
import type { ListedFlag } from "./cli-tables.ts";

/** The flags `def` gives its own command (local and persistent), or a command below it (persistent). */
function flagsFrom(def: CommandDef | undefined, own: boolean): readonly FlagDef[] {
  if (own) return [...(def?.local ?? []), ...(def?.persistent ?? [])];
  return def?.persistent ?? [];
}

/** The flag `--long` as a command at `path` parses it: its own, or a parent's persistent one. */
export function reachingFlag(
  table: CommandTable,
  path: readonly string[],
  long: string,
): FlagDef | undefined {
  for (let i = path.length; i >= 0; i--) {
    const def = table.commands[path.slice(0, i).join(" ")];
    const flag = flagsFrom(def, i === path.length).find(([name]) => name === long);
    if (flag !== undefined) return flag;
  }
  return undefined;
}

/**
 * The flags a gh help page lists as inherited that the table doesn't give
 * the command through a parent's persistent flags, as `-s/--long` strings.
 */
export function missingInheritedFlags(
  table: CommandTable,
  path: readonly string[],
  inherited: readonly ListedFlag[],
): string[] {
  const ancestors = Array.from({ length: path.length }, (_, i) => path.slice(0, i).join(" "));
  return inherited
    .filter(
      (flag) =>
        !ancestors.some((key) =>
          (table.commands[key]?.persistent ?? []).some(
            ([long, short]) => long === flag.long && short === flag.short,
          ),
        ),
    )
    .map(spelling);
}

/** A flag as help writes it: `--long`, or `-s/--long` when it has a shorthand. */
function spelling(flag: ListedFlag): string {
  if (flag.short === "") return `--${flag.long}`;
  return `-${flag.short}/--${flag.long}`;
}

/**
 * Where gh 2.99.0 adds `-R/--repo` (`cmdutil.EnableRepoOverride`): on these
 * commands, as a persistent flag, so each of them and every command below
 * takes it. heel's repo rules depend on parsing it.
 */
export const GH_REPO_FLAG_ROOTS: readonly string[] = [
  "agent-task create",
  "agent-task view",
  "browse",
  "cache",
  "discussion",
  "issue",
  "label",
  "pr",
  "project link",
  "project unlink",
  "release",
  "repo autolink",
  "repo deploy-key",
  "repo read-dir",
  "repo read-file",
  "repo rename",
  "ruleset",
  "run",
  "secret",
  "variable",
  "workflow",
];

/**
 * The commands at or below `GH_REPO_FLAG_ROOTS` that the table doesn't give
 * `-R/--repo` taking a value (a root missing from the table counts too).
 * Commands that take their arguments raw parse no flags, so they're skipped.
 */
export function missingRepoFlags(table: CommandTable): string[] {
  const missing = GH_REPO_FLAG_ROOTS.filter((root) => table.commands[root] === undefined);
  for (const [key, def] of Object.entries(table.commands)) {
    if (def.rawArgs === true) continue;
    const under = GH_REPO_FLAG_ROOTS.some((root) => key === root || key.startsWith(`${root} `));
    if (!under) continue;
    const flag = reachingFlag(table, key.split(" "), "repo");
    if (flag?.[1] !== "R" || flag[2] !== "value") missing.push(key);
  }
  return missing;
}
