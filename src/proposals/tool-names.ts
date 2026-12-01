import { type ListedTools, listedAccounts, toolNameProblem } from "../core/rules/tool-names.ts";
import { accountsUsableBy } from "../store/account-access.ts";
import type { HeelDb } from "../store/db.ts";
import type { ProposedRule } from "../store/proposals.ts";
import { compileProposedRules } from "./rules.ts";

/**
 * Pure: for each proposed rule, the tool its MCP account doesn't have, in
 * words (#395); null for a rule with nothing wrong. Only a warning: the
 * owner can still add the rule.
 */
export function proposedToolProblems(
  rules: readonly ProposedRule[],
  accounts: readonly ListedTools[],
): (string | null)[] {
  const compiled = compileProposedRules(rules);
  if (accounts.length === 0 || compiled.length !== rules.length) return rules.map(() => null);
  return compiled.map((rule) => toolNameProblem(rule, accounts));
}

/**
 * The owner's MCP accounts heel has listed tools for: the accounts their
 * agents use. None without a tool list to check against.
 */
export function ownerListedTools(
  db: HeelDb,
  owner: { orgId: string; ownerId: string },
  listed: ((accountId: string) => readonly string[] | null) | undefined,
): ListedTools[] {
  if (listed === undefined) return [];
  return listedAccounts(accountsUsableBy(db, owner.orgId, owner.ownerId), listed);
}

/** What `heel_propose_rules` adds to its answer: `rule 1: railway has no tool ...`, only when there is one. */
export function proposalToolWarnings(
  db: HeelDb,
  owner: { orgId: string; ownerId: string },
  rules: readonly ProposedRule[],
  listed: ((accountId: string) => readonly string[] | null) | undefined,
): { warnings?: string[] } {
  const problems = proposedToolProblems(rules, ownerListedTools(db, owner, listed));
  const warnings = problems.flatMap((problem, i) => {
    if (problem === null) return [];
    return [`rule ${i + 1}: ${problem}`];
  });
  if (warnings.length === 0) return {};
  return { warnings };
}
