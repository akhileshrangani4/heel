import { canonicalHash } from "../../core/canonical.ts";
import { missingSignInSetup } from "../../definitions/sign-in-setup.ts";
import { compileGrant } from "../../grants/compile.ts";
import { serviceActions } from "../../requests/actions.ts";
import { KEY_HINTS, needsKey, serviceLabel } from "../../requests/connection.ts";
import { coverage } from "../../requests/coverage.ts";
import { accountState } from "../../store/accounts.ts";
import type { RequestRow } from "../../store/agent-requests.ts";
import { agentIsLive } from "../../store/agents.ts";
import { type AccountStatus, aliasTaken } from "../../store/directory.ts";
import { liveGrants } from "../../store/grants.ts";
import { modeFor } from "../../store/modes.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { nameOf } from "../http.ts";
import type { SessionView } from "../sessions.ts";
import type { RequestPageProps } from "../ui/requests.ts";

/** What the passkey signs: the request and exactly what it asks for. */
export function requestHash(row: RequestRow): string {
  return canonicalHash({ id: row.id, kind: row.kind, details: row.details });
}

/** Why it can't be connected as asked; checked when the page loads and again on confirm. */
export function problemOf(deps: HumanPlaneDeps, row: RequestRow): string | null {
  if (!agentIsLive(deps.db, row.agentId)) {
    return "The agent that asked has been revoked. Reject this request.";
  }
  if (!aliasTaken(deps.db, deps.orgId, row.details.alias)) return null;
  return `This heel already has an account named ${row.details.alias}.`;
}

/** The status of the account an approved request connected; null before there is one. */
function statusOfConnected(deps: HumanPlaneDeps, row: RequestRow): AccountStatus | null {
  if (row.accountId === null) return null;
  return accountState(deps.db, row.accountId)?.status ?? null;
}

/**
 * A connection request as its page shows it: what the agent asks for in
 * heel's words, and what the owner's rules would let it do with the account.
 */
export function requestView(
  deps: HumanPlaneDeps,
  session: SessionView,
  row: RequestRow,
  query: Record<string, string>,
  now: Date,
): RequestPageProps {
  const signIns = {
    google: deps.providerClients.google !== null || deps.builtInGoogle != null,
    microsoft: deps.providerClients.microsoft !== null,
  };
  const agent = nameOf(deps, "agent", row.agentId);
  const { details } = row;
  const accountStatus = statusOfConnected(deps, row);
  return {
    id: row.id,
    agent,
    status: row.status,
    service: serviceLabel(details),
    provider: details.provider,
    alias: details.alias,
    url: details.url ?? null,
    oauth: details.oauth ?? false,
    why: row.why,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    decision:
      row.decidedBy === null || row.decidedAt === null
        ? null
        : { by: nameOf(deps, "user", row.decidedBy), at: row.decidedAt },
    now,
    coverage: coverage(deps.rules.set, nameOf(deps, "user", row.ownerId), agent, details, {
      actions: serviceActions(details.provider),
      grants: liveGrants(deps.db, deps.orgId, row.agentId, now).flatMap((g) => {
        try {
          return [{ id: g.id, rule: compileGrant(g.match, { id: g.id }).rule }];
        } catch {
          return [];
        }
      }),
      mode: modeFor(deps.db, deps.orgId, row.ownerId, deps.watchFallback ? "shadow" : "enforce"),
    }),
    problem: problemOf(deps, row),
    setup: missingSignInSetup(details.provider, signIns),
    hash: requestHash(row),
    reject: {
      action: `/requests/${encodeURIComponent(row.id)}/reject`,
      csrfToken: session.csrfToken,
    },
    signIn:
      accountStatus !== null && accountStatus !== "active" && deps.upstreamOAuth !== null
        ? { action: "/connections/sign-in", csrfToken: session.csrfToken }
        : null,
    // Only the outcome the request actually had, whatever the link says.
    outcome:
      "approved" in query && row.status === "approved"
        ? "approved"
        : "rejected" in query && row.status === "rejected"
          ? "rejected"
          : null,
    // Only a caution, so a crafted link can show it and do no harm.
    unchecked: "unchecked" in query,
    key: needsKey(details.provider)
      ? { hint: KEY_HINTS[details.provider as keyof typeof KEY_HINTS] }
      : null,
  };
}
