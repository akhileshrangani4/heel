import { canonicalHash } from "../../core/canonical.ts";
import type { Mode } from "../../core/modes.ts";
import { missingSignInSetup } from "../../definitions/sign-in-setup.ts";
import { compileGrant } from "../../grants/compile.ts";
import { serviceActions } from "../../requests/actions.ts";
import { KEY_HELP, type KeyService, needsKey, serviceLabel } from "../../requests/connection.ts";
import { coverage } from "../../requests/coverage.ts";
import type { ConnectionRequestRow, RequestRow } from "../../store/agent-requests.ts";
import { agentIsLive } from "../../store/agents.ts";
import { type DeliveryView, deliveriesFor } from "../../store/deliveries.ts";
import { type AccountStatus, aliasTaken, ownedAccountById } from "../../store/directory.ts";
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
export function connectionProblem(deps: HumanPlaneDeps, row: ConnectionRequestRow): string | null {
  if (!agentIsLive(deps.db, deps.orgId, row.agentId)) {
    return "The agent that asked has been revoked. Reject this request.";
  }
  if (!aliasTaken(deps.db, deps.orgId, row.details.alias)) return null;
  return `This heel already has an account named ${row.details.alias}.`;
}

/** The status of the account an approved request connected; null before there is one. */
function statusOfConnected(deps: HumanPlaneDeps, row: ConnectionRequestRow): AccountStatus | null {
  if (row.accountId === null) return null;
  return ownedAccountById(deps.db, deps.orgId, row.ownerId, row.accountId)?.status ?? null;
}

/**
 * A connection request as its page shows it: what the agent asks for in
 * heel's words, and what the owner's rules would let it do with the account.
 */
export function requestView(
  deps: HumanPlaneDeps,
  session: SessionView,
  row: ConnectionRequestRow,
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
    decision: decisionOf(deps, row),
    now,
    coverage: coverage(deps.rules.set, nameOf(deps, "user", row.ownerId), agent, details, {
      actions: serviceActions(details.provider),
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
    }),
    problem: connectionProblem(deps, row),
    setup: missingSignInSetup(details.provider, signIns),
    hash: requestHash(row),
    reject: {
      action: `/requests/${encodeURIComponent(row.id)}/reject`,
      csrfToken: session.csrfToken,
    },
    signIn: signInForm(deps, session, accountStatus),
    outcome: outcomeOf(query, row),
    // Only a caution, so a crafted link can show it and do no harm.
    unchecked: "unchecked" in query,
    key: keyPrompt(details.provider),
    deliveries: deliveriesOf(deps, session, row, now),
  };
}

<<<<<<< HEAD
/** Who decided a request and when; null while it waits. */
export function decisionOf(deps: HumanPlaneDeps, row: RequestRow): { by: string; at: Date } | null {
=======
/** The viewer's own notifications, while the request waits on them. */
function deliveriesOf(
  deps: HumanPlaneDeps,
  session: SessionView,
  row: RequestRow,
  now: Date,
): readonly DeliveryView[] | null {
  if (row.status !== "pending" || row.expiresAt <= now) return null;
  return deliveriesFor(deps.db, deps.orgId, { requestId: row.id }, session.userId);
}

function decisionOf(deps: HumanPlaneDeps, row: RequestRow): RequestPageProps["decision"] {
>>>>>>> origin/main
  if (row.decidedBy === null || row.decidedAt === null) return null;
  return { by: nameOf(deps, "user", row.decidedBy), at: row.decidedAt };
}

/** `heel serve --watch`: rows with no stored mode behave as shadow. */
function fallbackMode(deps: HumanPlaneDeps): Mode {
  if (deps.watchFallback) return "shadow";
  return "enforce";
}

/** Signing in again, for an account the request connected that needs it. */
function signInForm(
  deps: HumanPlaneDeps,
  session: SessionView,
  accountStatus: AccountStatus | null,
): RequestPageProps["signIn"] {
  if (accountStatus !== null && accountStatus !== "active" && deps.upstreamOAuth !== null) {
    return { action: "/connections/sign-in", csrfToken: session.csrfToken };
  }
  return null;
}

/** Only the outcome the request actually had, whatever the link says. */
function outcomeOf(
  query: Record<string, string>,
  row: ConnectionRequestRow,
): RequestPageProps["outcome"] {
  if ("approved" in query && row.status === "approved") return "approved";
  if ("rejected" in query && row.status === "rejected") return "rejected";
  return null;
}

function keyPrompt(provider: string): RequestPageProps["key"] {
  if (!needsKey(provider)) return null;
  const { key, url, permissions, tradeoff } = KEY_HELP[provider as KeyService];
  return { what: key, url, permissions, tradeoff };
}
