import {
  type CallToolResult,
  ProtocolError,
  ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import { and, eq, gt } from "drizzle-orm";
import { pendingProposals } from "../../proposals/rules.ts";
import { accountsUsableBy } from "../../store/account-access.ts";
import { pendingRequests } from "../../store/agent-requests.ts";
import { agentRequests, ruleProposals } from "../../store/schema/proposals.ts";
import { isMcpProvider } from "../../vault/providers.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";
import { agentStillLive } from "../agent-tokens.ts";
import { CONNECTED_NOTE_MS, connectedKeyNote } from "./connected.ts";
import type { HeelTool, HeelToolsContext } from "./heel-tools.ts";
import { jsonResult } from "./results.ts";
import { HEEL_ACCOUNTS_TOOL } from "./tool-descriptions.ts";
import {
  ACCOUNTS_CHANGED,
  type AccountsWait,
  type Held,
  NOTHING_WAITING,
  nothingChanged,
} from "./wait.ts";

/**
 * `heel_accounts`, one of heel's own tools: the accounts an agent can use and
 * what it asked for that still waits, held open with `wait: true`.
 */
export function heelAccountsTool({ deps, now, hold, canHold }: HeelToolsContext): HeelTool {
  /** The ids of what this agent asked for that still waits for its owner, as one string. */
  function waitingKey(agent: AuthenticatedAgent): string {
    // Read-only and narrow, as it runs every poll; marking rows expired is left to heelAccounts.
    const at = now();
    const requests = deps.db
      .select({ id: agentRequests.id })
      .from(agentRequests)
      .where(
        and(
          eq(agentRequests.agentId, agent.agentId),
          eq(agentRequests.status, "pending"),
          gt(agentRequests.expiresAt, at),
        ),
      )
      .all();
    const proposals = deps.db
      .select({ id: ruleProposals.id })
      .from(ruleProposals)
      .where(
        and(
          eq(ruleProposals.agentId, agent.agentId),
          eq(ruleProposals.origin, "agent"),
          eq(ruleProposals.status, "pending"),
          gt(ruleProposals.expiresAt, at),
        ),
      )
      .all();
    return [...requests, ...proposals]
      .map((row) => row.id)
      .sort()
      .join(",");
  }

  /**
   * What a held `heel_accounts` watches: what the agent asked for that still
   * waits, and each account it can use with its status. An account its owner
   * connects another way (`heel connect` for a key, leaving the request open)
   * or reconnects changes it too.
   */
  function watched(agent: AuthenticatedAgent): { waiting: string; key: string } {
    const waiting = waitingKey(agent);
    const usable = accountsUsableBy(deps.db, agent.orgId, agent.ownerId)
      .map((a) => `${a.alias}:${a.status}`)
      .join(",");
    return { waiting, key: `${waiting};${usable}` };
  }

  /**
   * `heel_accounts` with `wait: true`: held until something this agent
   * asked for is decided or expires, or one of its accounts connects or
   * changes, so it learns of a connection or a rule without its person
   * telling it to look again. Nothing waiting answers at once. The answer's
   * `wait` says which happened, so a window that ends with nothing changed
   * can't be read as the owner's answer.
   */
  async function heelAccountsWaiting(
    agent: AuthenticatedAgent,
    args: Record<string, unknown>,
    held: Held,
  ): Promise<CallToolResult> {
    if (args["wait"] !== true) return heelAccounts(agent);
    const before = watched(agent);
    let wait = NOTHING_WAITING;
    if (before.waiting !== "") {
      const started = Date.now();
      const holding = canHold(held);
      const changed = await hold(held, () => watched(agent).key !== before.key);
      wait = changed ? ACCOUNTS_CHANGED : nothingChanged(holding ? Date.now() - started : null);
    }
    if (!agentStillLive(deps.db, agent, now())) {
      throw new ProtocolError(ProtocolErrorCode.InvalidRequest, "This agent is no longer active");
    }
    return heelAccounts(agent, wait);
  }

  /** The accounts this agent asked for that its owner connected in the last day. */
  function justConnected(agent: AuthenticatedAgent, at: Date): Set<string> {
    const rows = deps.db
      .select({ accountId: agentRequests.accountId })
      .from(agentRequests)
      .where(
        and(
          eq(agentRequests.agentId, agent.agentId),
          eq(agentRequests.status, "approved"),
          gt(agentRequests.decidedAt, new Date(at.getTime() - CONNECTED_NOTE_MS)),
        ),
      )
      .all();
    return new Set(rows.flatMap((row) => (row.accountId === null ? [] : [row.accountId])));
  }

  /** The agent's accounts and what it asked for that still waits. Names only. */
  function heelAccounts(agent: AuthenticatedAgent, wait?: AccountsWait): CallToolResult {
    const at = now();
    const asked = justConnected(agent, at);
    const answer = {
      // First, so the agent reads how the wait ended before the lists.
      ...(wait === undefined ? {} : { wait }),
      accounts: accountsUsableBy(deps.db, agent.orgId, agent.ownerId).map((a) => {
        // A key it asked for, now working: what the owner can do with other copies of it.
        const next =
          asked.has(a.id) && a.status === "active" ? connectedKeyNote(a.provider, a.alias) : null;
        return {
          alias: a.alias,
          // A remote MCP server's provider id carries heel's own key; the agent sees "mcp".
          service: isMcpProvider(a.provider) ? "mcp" : a.provider,
          status: a.status,
          ...(next === null ? {} : { next }),
        };
      }),
      waiting: {
        connections: pendingRequests(deps.db, agent.ownerId, at)
          .filter((r) => r.agentId === agent.agentId)
          .map((r) => ({
            alias: r.details.alias,
            service: r.details.provider,
            expiresAt: r.expiresAt.toISOString(),
          })),
        ruleProposals: pendingProposals(deps.db, agent.ownerId, at)
          // Only its own: heel's suggestions about it aren't the agent's to see.
          .filter((p) => p.agentId === agent.agentId && p.origin === "agent")
          .map((p) => ({ proposalId: p.id, expiresAt: p.expiresAt.toISOString() })),
      },
      ...(deps.approvalsUrl === undefined ? {} : { approveAt: deps.approvalsUrl }),
    };
    return jsonResult(answer);
  }

  return { tool: HEEL_ACCOUNTS_TOOL, call: heelAccountsWaiting };
}
