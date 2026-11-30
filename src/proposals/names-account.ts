import { namesAccount } from "../requests/coverage.ts";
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
  const compiled = compileProposedRules(rules);
  if (compiled.length !== rules.length) return null;
  const names = compiled.map((rule) => namesAccount(rule, details));
  if (!names.includes(true)) return null;
  return names;
}
