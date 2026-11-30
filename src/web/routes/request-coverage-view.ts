import type { Mode } from "../../core/modes.ts";
import type { RuleSet } from "../../core/rules/evaluate.ts";
import { compileGrant } from "../../grants/compile.ts";
import { serviceActions } from "../../requests/actions.ts";
import { type Coverage, coverage } from "../../requests/coverage.ts";
import type { ConnectionRequestRow } from "../../store/agent-requests.ts";
import { liveGrants } from "../../store/grants.ts";
import { modeFor } from "../../store/modes.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { nameOf } from "../http.ts";

/** What the rules in `set` and the agent's grants would let the agent do with the account. */
export function requestCoverage(
  deps: HumanPlaneDeps,
  row: ConnectionRequestRow,
  set: RuleSet | null,
  now: Date,
): Coverage {
  const agent = nameOf(deps, "agent", row.agentId);
  return coverage(set, nameOf(deps, "user", row.ownerId), agent, row.details, {
    actions: serviceActions(row.details.provider),
    grants: liveGrants(deps.db, deps.orgId, row.agentId, now).flatMap((g) => {
      try {
        const compiled = compileGrant(g.match, { id: g.id });
        if (!compiled.ok) return [];
        return [{ id: g.id, rule: compiled.rule }];
      } catch {
        return [];
      }
    }),
    mode: modeFor(deps.db, deps.orgId, row.ownerId, fallbackMode(deps)),
  });
}

/** `heel serve --watch`: rows with no stored mode behave as shadow. */
function fallbackMode(deps: HumanPlaneDeps): Mode {
  if (deps.watchFallback) return "shadow";
  return "enforce";
}
