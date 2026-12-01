import { listedAccounts, toolNameProblem } from "../core/rules/tool-names.ts";
import { accountsUsableBy } from "../store/account-access.ts";
import type { HeelDb } from "../store/db.ts";
import type { ProposedRule } from "../store/proposals.ts";
import { compileProposedRules } from "./rules.ts";

/**
 * For each proposed rule, the tool its MCP account doesn't have, in words
 * (#395); null for a rule with nothing wrong. Only a warning: the owner can
 * still add the rule. Only accounts the owner may use are checked: the agent
 * reads these warnings, so they never name another user's tools.
 */
export function proposedToolProblems(
  db: HeelDb,
  owner: { orgId: string; ownerId: string },
  rules: readonly ProposedRule[],
  listed: ((accountId: string) => readonly string[] | null) | undefined,
): (string | null)[] {
  const compiled = compileProposedRules(rules);
  if (listed === undefined || compiled.length !== rules.length) return rules.map(() => null);
  const accounts = listedAccounts(accountsUsableBy(db, owner.orgId, owner.ownerId), listed);
  return compiled.map((rule) => toolNameProblem(rule, accounts));
}

/** What `heel_propose_rules` adds to its answer: `rule 1: railway has no tool ...`, only when there is one. */
export function proposalToolWarnings(
  db: HeelDb,
  owner: { orgId: string; ownerId: string },
  rules: readonly ProposedRule[],
  listed: ((accountId: string) => readonly string[] | null) | undefined,
): { warnings?: string[] } {
  const problems = proposedToolProblems(db, owner, rules, listed);
  const warnings = problems.flatMap((problem, i) => {
    if (problem === null) return [];
    return [`rule ${i + 1}: ${problem}`];
  });
  if (warnings.length === 0) return {};
  return { warnings };
}
