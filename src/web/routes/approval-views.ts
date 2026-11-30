import { serviceLabel } from "../../requests/connection.ts";
import { pendingRequests } from "../../store/agent-requests.ts";
import type { ApprovalRecord } from "../../store/approvals.ts";
import { hintsFor } from "../../store/hints.ts";
import { pendingProposals } from "../../store/proposals.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { nameOf } from "../http.ts";
import { pauseNoticeFor } from "../pause-targets.ts";
import type { SessionView } from "../sessions.ts";
import type { ApprovalRequestView } from "../ui/approval-request.ts";
import type { PendingRow } from "../ui/pending-list.ts";
import { type ProposalCard, proposalCards } from "../ui/proposal-cards.ts";
import { type RequestCard, requestCards } from "../ui/request-cards.ts";
import {
  emailPreviewFrom,
  headline,
  httpPreviewFrom,
  mailPreviewFrom,
  mergePreviewFrom,
} from "../ui/summary.ts";

/**
 * What the Approvals pages show, built from what heel stored: a call's row on
 * the list and its full page, and the cards for the connection requests and
 * rule proposals that wait on the same list.
 */

function decisionOf(record: ApprovalRecord): ApprovalRequestView["decision"] {
  if (record.row.decidedAt === null) return null;
  return { by: record.decidedByName ?? "unknown", at: record.row.decidedAt };
}

/** The request as the page shows it. Everything comes from the stored, normalized call. */
export function requestView(
  record: ApprovalRecord,
  hints: ApprovalRequestView["hints"] = [],
): ApprovalRequestView {
  const { row } = record;
  return {
    id: row.id,
    callHash: row.callHash,
    status: record.status,
    origin: row.origin,
    agent: record.agentName,
    runId: row.runId,
    account: row.account,
    provider: row.call.provider,
    surface: row.call.surface,
    tool: row.tool,
    action: row.call.action ?? null,
    rule: row.rule,
    reason: row.reason,
    script: row.script ?? null,
    client: row.client,
    args: row.call.args,
    // Built from the stored call, never from what the agent said about it.
    email: mailPreviewFrom(row.call.action ?? null, row.call.args),
    merge: mergePreviewFrom(row.call.action ?? null, row.call.args),
    http: httpPreviewFrom(row.call),
    items: row.call.items,
    counts: [],
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    decision: decisionOf(record),
    executedAt: row.executedAt,
    hints,
  };
}

/** Stored hints, plus "on the way" for a configured adapter that hasn't answered a pending request. */
export function pageHints(
  deps: HumanPlaneDeps,
  record: ApprovalRecord,
): ApprovalRequestView["hints"] {
  const stored = hintsFor(deps.db, record.row.id);
  if (record.status !== "pending") return stored;
  const waiting = (deps.hintAdapters ?? [])
    .filter((name) => !stored.some((s) => s.adapter === name))
    .map((adapter) => ({ adapter, result: { status: "pending" as const } }));
  return [...stored, ...waiting];
}

export function pendingRow(deps: HumanPlaneDeps, record: ApprovalRecord): PendingRow {
  const { row } = record;
  return {
    id: row.id,
    href: `/approvals/${encodeURIComponent(row.id)}`,
    status: record.status,
    origin: row.origin,
    agent: record.agentName,
    account: row.account,
    action: row.call.action ?? null,
    tool: row.tool,
    rule: row.rule,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    pausedBy: pauseNoticeFor(deps.db, row.call),
    // The same sentence the request page leads with, built from the stored call.
    headline: headline({
      agent: record.agentName,
      action: row.call.action ?? null,
      tool: row.tool,
      account: row.account,
      email: emailPreviewFrom(row.call.action ?? null, row.call.args),
      merge: mergePreviewFrom(row.call.action ?? null, row.call.args),
      http: httpPreviewFrom(row.call),
    }),
    client: row.client,
    reason: row.reason,
  };
}

/** Waiting requests for the Approvals page. */
export function requestCardsFor(deps: HumanPlaneDeps, session: SessionView, now: Date) {
  const cards: RequestCard[] = pendingRequests(deps.db, deps.orgId, session.userId, now).map(
    (row): RequestCard => {
      const shared = {
        id: row.id,
        agent: nameOf(deps, "agent", row.agentId),
        why: row.why,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
      };
      if (row.kind === "rename") return { ...shared, kind: "rename", to: row.details.to };
      const { details } = row;
      return {
        ...shared,
        kind: "connection",
        service: serviceLabel(details),
        provider: details.provider,
        alias: details.alias,
      };
    },
  );
  return { count: cards.length, cards: requestCards(cards, now) };
}

/** Pending proposals for the Approvals page. */
export function proposalCardsFor(deps: HumanPlaneDeps, session: SessionView, now: Date) {
  const cards: ProposalCard[] = pendingProposals(deps.db, deps.orgId, session.userId, now).map(
    (row) => ({
      id: row.id,
      agent: nameOf(deps, "agent", row.agentId),
      rules: row.rules.length,
      hide: row.hide.length,
      workdirs: row.workdirs.length,
      reason: row.reason,
      origin: row.origin,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    }),
  );
  return { count: cards.length, cards: proposalCards(cards, now) };
}
