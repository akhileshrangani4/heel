import { readFileSync } from "node:fs";
import { type LoadedRules, loadRuleFiles, rulesPaths } from "../config/rules.ts";
import { formatYamlIssue, parseYamlStrict, type YamlIssue } from "../config/yaml.ts";
import { type CaseResult, type RulesCase, RulesCasesFile } from "../core/rules/cases.ts";
import type { RuleSet } from "../core/rules/evaluate.ts";
import { type HideGapAccount, hideGapMessage, hideGaps } from "../core/rules/hide-gaps.ts";
import { BUILT_IN_ACTIONS } from "../drafting/draft.ts";
import { hasErrnoCode } from "../util/errno.ts";
import type { CliIo } from "./common.ts";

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
  io.stderr.write(formatInvalid("rules are invalid", errors));
  for (const warning of loaded.warnings) io.stderr.write(`  warn  ${formatYamlIssue(warning)}\n`);
  return null;
}

export function readCases(io: CliIo, path: string): RulesCase[] | null {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if (!hasErrnoCode(error, "ENOENT")) throw error;
    io.stderr.write(`heel: cases file not found: ${path}\n`);
    return null;
  }
  const read = parseYamlStrict(source, path, RulesCasesFile);
  if (read.ok) return read.data.cases;
  io.stderr.write(formatInvalid("cases file is invalid", read.issues));
  return null;
}

export function formatInvalid(what: string, issues: readonly YamlIssue[]): string {
  return `heel: ${what} (${count(issues.length, "problem")}):\n${issues.map((issue) => `  ${formatYamlIssue(issue)}\n`).join("")}`;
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
 * can't hide in; null when heel isn't running.
 */
export function formatCheckReport(
  loaded: LoadedRules,
  accounts: readonly HideGapAccount[] | null = null,
): string {
  const lines: string[] = [];
  if (loaded.files.length === 0) {
    lines.push("No rules files: every call is denied.");
  }
  for (const file of loaded.files) {
    const who = whose(file);
    lines.push(
      `ok    ${file.file} (${who}): ${count(file.rules, "rule")}, ${count(file.hide, "hide entry", "hide entries")}`,
    );
  }
  for (const warning of loaded.warnings) lines.push(`warn  ${formatYamlIssue(warning)}`);
  const aliases = accounts && new Set(accounts.map((a) => a.alias));
  for (const line of unknownNames(loaded.set, aliases)) lines.push(`warn  ${line}`);
  for (const gap of hideGaps(loaded.set, accounts ?? [])) {
    lines.push(`warning: ${hideGapMessage(gap)}`);
  }
  const namesAccounts = [loaded.set.org, ...loaded.set.owners.values()]
    .filter((file) => file !== null)
    .some((file) => file.rules.some((rule) => rule.names.accounts.size > 0));
  if (accounts === null && namesAccounts) {
    lines.push("note  heel isn't running, so account names weren't checked");
  }
  return `${lines.join("\n")}\n`;
}

/** Pure: what `heel rules test` prints, one line per case and a summary. */
export function formatCaseResults(results: readonly CaseResult[]): string {
  const lines = results.map(formatCaseLine);
  const passed = results.filter((result) => result.outcome === "pass").length;
  const failed = results.filter((result) => result.outcome === "fail").length;
  const errored = results.length - passed - failed;
  const summary = [`${passed} passed`, `${failed} failed`];
  if (errored > 0) summary.push(`${errored} could not run`);
  return `${lines.join("\n")}\n\n${summary.join(", ")}\n`;
}

function formatCaseLine(result: CaseResult): string {
  switch (result.outcome) {
    case "pass":
      return `ok    ${result.name}: ${result.actual}`;
    case "fail":
      return `FAIL  ${result.name}\n        expected: ${result.expected}\n        got:      ${result.actual}`;
    case "error":
      return `ERROR ${result.name}: ${result.message}`;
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

function whose(file: { layer: string; user?: string | null }): string {
  if (file.layer === "org") return "org";
  return `user ${file.user ?? "?"}`;
}
