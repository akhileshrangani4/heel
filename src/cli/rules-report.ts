import { readFileSync } from "node:fs";
import { type AdminAddress, adminCall } from "../admin/client.ts";
import { type LoadedRules, loadRuleFiles, rulesPaths } from "../config/rules.ts";
import { formatYamlIssue, parseYamlStrict, type YamlIssue } from "../config/yaml.ts";
import { type CaseResult, type RulesCase, RulesCasesFile } from "../core/rules/cases.ts";
import type { RuleSet } from "../core/rules/evaluate.ts";
import { type HideGapAccount, hideGapMessage, hideGaps } from "../core/rules/hide-gaps.ts";
import { type ListedTools, toolNameWarnings } from "../core/rules/tool-names.ts";
import { BUILT_IN_ACTIONS } from "../drafting/draft.ts";
import { hasErrnoCode } from "../util/errno.ts";
import type { CliIo } from "./common.ts";
import { errorPrefix, failed, type Paint, paint, warn } from "./style.ts";

const PLAIN = paint(false);

/**
 * Reading the rules files and a cases file for `heel rules`, and what
 * `heel rules check` and `heel rules test` print.
 */

/**
 * The loaded rules, or null after printing every problem to stderr. Warnings
 * print with the errors, so one run shows everything to fix.
 */
export function loadOrReport(io: CliIo, home: string): LoadedRules | null {
  const { errors, failed: _failed, ...loaded } = loadRuleFiles(rulesPaths(home));
  if (errors.length === 0) return loaded;
  const p = paint(io.color === true);
  io.stderr.write(formatInvalid("rules are invalid", errors, p));
  for (const warning of loaded.warnings) {
    io.stderr.write(`  ${warn(p, formatYamlIssue(warning))}\n`);
  }
  return null;
}

/** The MCP tool names the running heel last listed; none when it is stopped or too old to say. */
export async function listedTools(address: AdminAddress): Promise<ListedTools[]> {
  try {
    const listed = await adminCall(address, { method: "account.tools" });
    if (listed.ok) return listed.result;
    return [];
  } catch {
    return [];
  }
}

export function readCases(io: CliIo, path: string): RulesCase[] | null {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if (!hasErrnoCode(error, "ENOENT")) throw error;
    io.stderr.write(`${errorPrefix(paint(io.color === true))} cases file not found: ${path}\n`);
    return null;
  }
  const read = parseYamlStrict(source, path, RulesCasesFile);
  if (read.ok) return read.data.cases;
  io.stderr.write(formatInvalid("cases file is invalid", read.issues, paint(io.color === true)));
  return null;
}

export function formatInvalid(what: string, issues: readonly YamlIssue[], p = PLAIN): string {
  const lines = issues.map((issue) => `  ${failed(p, formatYamlIssue(issue))}\n`);
  return `${errorPrefix(p)} ${what} (${count(issues.length, "problem")}):\n${lines.join("")}`;
}

/**
 * Pure: names in the rules that match nothing, so the rule never fires.
 * Actions are checked when they use a built-in prefix (`email.`, `github.`,
 * ...): an HTTP account may name its own actions (`x-heel-action`), but
 * `email.sends` is a typo. Accounts are checked against `accounts`, the
 * running heel's aliases, when given.
 */
export function unknownNames(set: RuleSet, accounts: ReadonlySet<string> | null): string[] {
  const prefixes = new Set([...BUILT_IN_ACTIONS].map((action) => action.split(".")[0]));
  const files = [set.org, ...set.owners.values()].filter((file) => file !== null);
  const lines: string[] = [];
  for (const file of files) {
    for (const rule of file.rules) {
      const at = `${rule.ref.file}:${rule.ref.line}`;
      for (const action of rule.names.actions) {
        const prefix = action.split(".")[0] ?? "";
        if (prefixes.has(prefix) && !BUILT_IN_ACTIONS.has(action)) {
          const same = [...BUILT_IN_ACTIONS].filter((a) => a.startsWith(`${prefix}.`)).sort();
          lines.push(
            `${at}: action "${action}" doesn't exist, so this rule never matches. ${prefix} actions: ${same.join(", ")}`,
          );
        }
      }
      if (accounts === null) continue;
      for (const account of rule.names.accounts) {
        if (!accounts.has(account)) {
          const known = [...accounts].sort();
          lines.push(
            `${at}: no account named "${account}", so this rule never matches until one is connected. ${accountsLine(known)}`,
          );
        }
      }
    }
  }
  return lines;
}

/**
 * `accounts` are the running heel's, by alias, with the operations each
 * can't hide in; null when heel isn't running. `tools` are its MCP accounts'
 * tool names, as it last listed them.
 */
export function formatCheckReport(
  loaded: LoadedRules,
  accounts: readonly HideGapAccount[] | null = null,
  p: Paint = PLAIN,
  tools: readonly ListedTools[] = [],
): string {
  const lines: string[] = [];
  if (loaded.files.length === 0) {
    lines.push(warn(p, "No rules files, so every call is denied."));
  }
  for (const file of loaded.files) {
    lines.push(`${p.green("✓")} ${file.file}  ${p.dim(fileCounts(file))}`);
  }
  for (const warning of loaded.warnings) lines.push(warn(p, formatYamlIssue(warning)));
  const aliases = accounts && new Set(accounts.map((a) => a.alias));
  for (const line of unknownNames(loaded.set, aliases)) lines.push(warn(p, line));
  for (const line of toolNameWarnings(loaded.set, tools)) lines.push(warn(p, line));
  for (const gap of hideGaps(loaded.set, accounts ?? [])) {
    const message = hideGapMessage(gap);
    lines.push(warn(p, `${message.charAt(0).toUpperCase()}${message.slice(1)}`));
  }
  const namesAccounts = [loaded.set.org, ...loaded.set.owners.values()]
    .filter((file) => file !== null)
    .some((file) => file.rules.some((rule) => rule.names.accounts.size > 0));
  if (accounts === null && namesAccounts) {
    lines.push(p.dim("  heel isn't running, so account names weren't checked"));
  }
  return `${lines.join("\n")}\n`;
}

/** Pure: a rules file's counts, leaving out hide entries when it has none. */
function fileCounts(file: { rules: number; hide: number }): string {
  const counts = [count(file.rules, "rule")];
  if (file.hide > 0) counts.push(count(file.hide, "hide entry", "hide entries"));
  return counts.join(", ");
}

/** Pure: what `heel rules test` prints, one line per case and a summary. */
export function formatCaseResults(results: readonly CaseResult[], p: Paint = PLAIN): string {
  const lines = results.map((result) => formatCaseLine(result, p));
  const passed = results.filter((result) => result.outcome === "pass").length;
  const failed = results.filter((result) => result.outcome === "fail").length;
  const errored = results.length - passed - failed;
  const summary = [p.green(`${passed} passed`), toneIf(failed, p.red, `${failed} failed`)];
  if (errored > 0) summary.push(p.amber(`${errored} could not run`));
  return `${lines.join("\n")}\n\n${summary.join(", ")}\n`;
}

/** A count's text, coloured only when there is something to count. */
function toneIf(n: number, tone: (text: string) => string, text: string): string {
  if (n === 0) return text;
  return tone(text);
}

function formatCaseLine(result: CaseResult, p: Paint): string {
  switch (result.outcome) {
    case "pass":
      return `${p.green("✓")} ${result.name}  ${p.dim(result.actual)}`;
    case "fail":
      return `${failed(p, result.name)}\n    ${p.dim("expected")}  ${result.expected}\n    ${p.dim("got")}       ${result.actual}`;
    case "error":
      return warn(p, `${result.name}  ${p.dim(`could not run: ${result.message}`)}`);
  }
}

function count(n: number, one: string, many = `${one}s`): string {
  if (n === 1) return `${n} ${one}`;
  return `${n} ${many}`;
}

function accountsLine(known: readonly string[]): string {
  if (known.length === 0) return "No accounts are connected.";
  return `Accounts: ${known.join(", ")}`;
}
