import { functionName } from "../../codemode/stubs.ts";
import { editDistance } from "../../util/edit-distance.ts";
import type { CompiledRule } from "./compile.ts";
import type { RuleSet } from "./evaluate.ts";
import { type Condition, evalCondition } from "./match.ts";

/**
 * #395: a rule naming a tool an MCP account doesn't have never matches, and
 * nothing says so. The stubs call `list-projects` `list_projects`, so a rule
 * written from them is the usual way to get here. These warnings say which
 * name the server uses instead. Rules still match only the name as written:
 * they never match a second spelling (a rule must not match more than the
 * owner wrote, and the server's list can change without the rule changing).
 */

/** An account, and the tool names heel last read from its MCP server. */
export interface ListedTools {
  alias: string;
  /** As rules see it: `mcp:<alias it was connected as>` for an MCP server. */
  provider: string;
  /**
   * Null when heel can't say: a built-in or HTTP account, or an MCP server
   * not listed since heel started. A rule that could reach one is never
   * called dead.
   */
  tools: readonly string[] | null;
}

/** Pure: every account, with its tool names when it is an MCP server heel has listed since it started. */
export function listedAccounts(
  accounts: readonly { id: string; alias: string; provider: string }[],
  listed: (accountId: string) => readonly string[] | null,
): ListedTools[] {
  return accounts.map((account) => {
    let tools: readonly string[] | null = null;
    if (account.provider.startsWith("mcp:")) tools = listed(account.id);
    return { alias: account.alias, provider: account.provider, tools };
  });
}

const single = (value: string) => ({ kind: "single", value }) as const;

function holds(condition: Condition<unknown> | undefined, value: string): boolean {
  if (condition === undefined) return true;
  return evalCondition(condition, single(value)) === true;
}

/**
 * Pure: the accounts a rule could reach, among those listed. A rule with no
 * `account` or `provider` condition could be meant for any account, built-in
 * ones included, so it is left alone.
 */
function reached(rule: CompiledRule, accounts: readonly ListedTools[]): ListedTools[] {
  const account = rule.conditions.find((c) => c.key === "account");
  const provider = rule.conditions.find((c) => c.key === "provider");
  if (account === undefined && provider === undefined) return [];
  return accounts.filter((a) => holds(account, a.alias) && holds(provider, a.provider));
}

/** The name the stubs give a tool: `list-projects` is `list_projects`. */
function python(tool: string): string {
  return functionName(tool) ?? tool;
}

/** Pure: the tools a mistyped name most likely meant: its stub spelling first, then a near miss. */
export function nearestTools(typed: string, tools: readonly string[]): string[] {
  const same = tools.filter((t) => t !== typed && python(t) === python(typed));
  if (same.length > 0) return same;
  let best: { tool: string; d: number } | null = null;
  for (const tool of tools) {
    const d = editDistance(typed, tool);
    if (d <= 2 && d < typed.length && (best === null || d < best.d)) best = { tool, d };
  }
  if (best === null) return [];
  return [best.tool];
}

const quoted = (names: readonly string[]) => names.map((n) => JSON.stringify(n)).join(" or ");

/** `railway has`, or `railway and infra have`. */
function have(accounts: readonly ListedTools[]): string {
  const names = accounts.map((a) => a.alias);
  if (names.length === 1) return `${names[0]} has`;
  return `${names.join(" and ")} have`;
}

/** Pure: what is wrong with one rule's tool names, or null when nothing is. */
export function toolNameProblem(
  rule: CompiledRule,
  accounts: readonly ListedTools[],
): string | null {
  const tool = rule.conditions.find((c) => c.key === "tool");
  if (tool === undefined) return null;
  const reach = reached(rule, accounts);
  // One account it could reach that heel can't check, and the rule may well match there.
  if (reach.length === 0 || reach.some((a) => a.tools === null)) return null;
  const all = [...new Set(reach.flatMap((a) => a.tools ?? []))];
  const matchesSome = all.some((t) => holds(tool, t));
  const missing = [...rule.names.tools].filter((name) => !all.includes(name));
  if (missing.length > 0) {
    let effect = "so that part of the rule never matches";
    if (!matchesSome) effect = "so this rule never matches";
    const near = [...new Set(missing.flatMap((name) => nearestTools(name, all)))];
    let hint = "";
    if (near.length > 0) hint = ` Did you mean ${quoted(near)}?`;
    return `${have(reach)} no tool ${quoted(missing)}, ${effect}.${hint}`;
  }
  if (matchesSome) return null;
  // A pattern like `list_.*` written from the stubs: it matches the Python names, not the server's.
  const fromStubs = all.find((t) => t !== python(t) && holds(tool, python(t)));
  let hint = "";
  if (fromStubs !== undefined) {
    hint = ` Rules match the server's own names, like ${JSON.stringify(fromStubs)}, not the names in heel_stubs.`;
  }
  return `The tool condition matches no tool ${have(reach)}, so this rule never matches.${hint}`;
}

/** Pure: each rule in the set whose tool names a listed account doesn't have, as `file:line: problem`. */
export function toolNameWarnings(set: RuleSet, accounts: readonly ListedTools[]): string[] {
  if (accounts.length === 0) return [];
  const files = [set.org, ...set.owners.values()].filter((file) => file !== null);
  const lines: string[] = [];
  for (const file of files) {
    for (const rule of file.rules) {
      const problem = toolNameProblem(rule, accounts);
      if (problem !== null) lines.push(`${rule.ref.file}:${rule.ref.line}: ${problem}`);
    }
  }
  return lines;
}
