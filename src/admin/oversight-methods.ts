import { exportAuditPage } from "../audit/export.ts";
import type { RuleRef } from "../core/call.ts";
import { agentIdByName } from "../gateway/agents.ts";
import { describeProposal } from "../proposals/describe.ts";
import { serviceLabel } from "../requests/connection.ts";
import { readActivity } from "../store/activity.ts";
import { orgPendingRequests } from "../store/agent-requests.ts";
import { listAgents } from "../store/agents.ts";
import { listOrgApprovals } from "../store/approvals.ts";
import type { HeelDb } from "../store/db.ts";
import { findAccount, listUserNames } from "../store/directory.ts";
import { ADMIN_SOCKET_ACTOR, listPauses, type PauseKey, pause } from "../store/pauses.ts";
import { orgPendingProposals } from "../store/proposals.ts";
import { listStanding, revokeStanding } from "../store/standing.ts";
import {
  emailPreviewFrom,
  headline,
  httpPreviewFrom,
  mergePreviewFrom,
} from "../web/ui/summary.ts";
import { type AdminDeps, type AdminMethodHandlers, Refused, resolveOwner } from "./deps.ts";
import type { AdminRequest } from "./protocol.ts";

type PauseParams = Extract<AdminRequest, { method: "pause" }>["params"];

/** Whose rules a proposal changes, or its own heel run when it only adds workdirs. */
function proposalTarget(changesRules: boolean, ownerName: string): string {
  if (changesRules) return `for ${ownerName}'s rules`;
  return "for its heel run";
}

/** A rule as people read it: its name, else where it is. */
function ruleLabel(rule: RuleRef | null): string | null {
  if (rule === null) return null;
  return rule.name ?? `${rule.file}:${rule.line}`;
}

/**
 * The pause row a `heel pause` names. Targets are checked to exist, so a
 * typo fails loudly instead of pausing nothing.
 */
function pauseKeyFor(db: HeelDb, orgId: string, params: PauseParams): PauseKey {
  switch (params.scope) {
    case "global":
      return { scope: "global", target: "" };
    case "agent":
      return { scope: "agent", target: agentIdByName(db, orgId, params.name) };
    case "owner":
      return { scope: "owner", target: resolveOwner(db, orgId, params.name) };
    case "account": {
      const account = findAccount(db, orgId, params.name);
      if (!account) throw new Refused("not_found", `no account named "${params.name}"`);
      return { scope: "account", target: account.alias };
    }
  }
}

/**
 * What agents asked for and what heel did: `heel status`, `heel pause`,
 * `heel approvals`, `heel audit` and `heel tui`.
 */
export function oversightMethods(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    pause: (request) => {
      const key = pauseKeyFor(db, orgId, request.params);
      return { ...key, ...pause(db, orgId, key, ADMIN_SOCKET_ACTOR, now) };
    },
    "approvals.list": () =>
      listOrgApprovals(db, orgId, now).map(({ row, agentName, status }) => {
        const said = headline({
          agent: agentName,
          action: row.call.action ?? null,
          tool: row.tool,
          account: row.account,
          email: emailPreviewFrom(row.call.action ?? null, row.call.args),
          merge: mergePreviewFrom(row.call.action ?? null, row.call.args),
          http: httpPreviewFrom(row.call),
        });
        return {
          id: row.id,
          agent: agentName,
          account: row.account,
          status,
          summary: `${said.agent} wants to ${said.action} ${said.preposition} ${said.place}${said.rest}`,
          reason: row.reason,
          createdAt: row.createdAt.toISOString(),
          expiresAt: row.expiresAt.toISOString(),
          url: new URL(`/approvals/${encodeURIComponent(row.id)}`, deps.publicUrl).href,
        };
      }),
    "proposals.list": () => {
      // Rule proposals and connection requests: everything agents asked their owners for.
      const proposals = orgPendingProposals(db, orgId, now).map(
        ({ row, agentName, ownerName }) => ({
          id: row.id,
          agent: agentName,
          owner: ownerName,
          rules: row.rules.length,
          hide: row.hide.length,
          workdirs: row.workdirs.length,
          summary: `${agentName} proposes ${describeProposal(row.rules.length, row.hide.length, row.workdirs.length)} ${proposalTarget(row.rules.length + row.hide.length > 0, ownerName)}`,
          reason: row.reason,
          createdAt: row.createdAt.toISOString(),
          expiresAt: row.expiresAt.toISOString(),
          url: new URL(`/proposals/${encodeURIComponent(row.id)}`, deps.publicUrl).href,
        }),
      );
      const requests = orgPendingRequests(db, orgId, now).map(({ row, agentName, ownerName }) => ({
        id: row.id,
        agent: agentName,
        owner: ownerName,
        rules: 0,
        hide: 0,
        summary: `${agentName} asks ${ownerName} to connect ${serviceLabel(row.details)} as ${row.details.alias}`,
        reason: row.why,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        url: new URL(`/requests/${encodeURIComponent(row.id)}`, deps.publicUrl).href,
      }));
      return [...proposals, ...requests].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    "activity.list": (request) => {
      const { afterId, limit } = request.params;
      return readActivity(db, { orgId, ownerIds: null, afterId, limit }).map((row) => ({
        id: row.id,
        at: row.at.toISOString(),
        kind: row.kind,
        mode: row.mode,
        agentId: row.agentId,
        account: row.account,
        action: row.action ?? row.tool,
        rule: ruleLabel(row.rule),
        reason: row.reason,
      }));
    },
    "pause.list": () => {
      // Agents and owners are stored by id; people read them by name.
      const agentNames = new Map(listAgents(db, orgId).map((a) => [a.id, a.name]));
      const ownerNames = new Map(listUserNames(db, orgId).map((u) => [u.id, u.name]));
      const nameOf = (scope: string, target: string): string => {
        if (scope === "agent") return agentNames.get(target) ?? target;
        if (scope === "owner") return ownerNames.get(target) ?? target;
        if (scope === "global") return "everything";
        return target;
      };
      return listPauses(db, orgId).map((row) => ({
        scope: row.scope,
        target: row.target,
        targetName: nameOf(row.scope, row.target),
        pausedBy: row.pausedBy,
        pausedAt: row.pausedAt.toISOString(),
      }));
    },
    "standing.revoke": (request) => {
      const revoked = revokeStanding(db, orgId, request.params.id, null, now);
      if (revoked.ok) return { id: request.params.id, revoked: true };
      if (revoked.reason === "not_found") {
        throw new Refused("not_found", `no standing approval "${request.params.id}"`);
      }
      throw new Refused("conflict", `standing approval "${request.params.id}" is already revoked`);
    },
    "standing.list": () =>
      listStanding(db, orgId).map(({ row, agentName, account, covers }) => ({
        id: row.id,
        agent: agentName,
        account,
        scope: row.scope,
        covers,
        rule: row.rule,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
      })),
    "audit.export": (request) => {
      const { since, until, afterId, throughId, limit } = request.params;
      return exportAuditPage(db, orgId, {
        afterId,
        limit,
        ...(since !== undefined && { since: new Date(since) }),
        ...(until !== undefined && { until: new Date(until) }),
        ...(throughId !== undefined && { throughId }),
      });
    },
  } satisfies Partial<AdminMethodHandlers>;
}
