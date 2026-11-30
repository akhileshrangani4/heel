import { type AccountScope, accountScope } from "../requests/coverage.ts";
import type { ConnectionRequestDetails } from "../store/agent-requests.ts";
import type { ProposedRule } from "../store/proposals.ts";
import { compileProposedRules } from "./rules.ts";

/**
 * Pure: for each proposed rule, whether it names this account (an `account`
 * or `provider` condition that holds for it); null when none does. A
 * connection request and the proposal that names its account can be
 * approved together, with one passkey.
 */
export function rulesNaming(
  rules: readonly ProposedRule[],
  details: ConnectionRequestDetails,
): boolean[] | null {
  const scopes = ruleScopes(rules, details);
  if (scopes === null) return null;
  return scopes.map((scope) => scope === "this" || scope === "provider");
}

/** Each proposed rule's scope seen from this account; null when none names it. */
export function ruleScopes(
  rules: readonly ProposedRule[],
  details: ConnectionRequestDetails,
): AccountScope[] | null {
  const compiled = compileProposedRules(rules);
  if (compiled.length !== rules.length) return null;
  const scopes = compiled.map((rule) => accountScope(rule, details));
  if (!scopes.some((scope) => scope === "this" || scope === "provider")) return null;
  return scopes;
}
