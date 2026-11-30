import {
  type CallToolResult,
  ProtocolError,
  ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import { accountsUsableBy } from "../../store/account-access.ts";
import {
  connectedAccountIds,
  pendingRequests,
  type RequestRow,
  waitingAskIds,
} from "../../store/agent-requests.ts";
import { pendingProposals } from "../../store/proposals.ts";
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
    return waitingAskIds(deps.db, agent.orgId, agent.agentId, now()).sort().join(",");
  }

  /**
   * What a held `heel_accounts` watches: what the agent asked for that still
   * waits, and each account it can use with its status. An account its owner
   * connects another way (`heel connect` for a key, which closes the request)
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
    const wait = await waitForChange(agent, held);
    if (!agentStillLive(deps.db, agent, now())) {
      throw new ProtocolError(ProtocolErrorCode.InvalidRequest, "This agent is no longer active");
    }
    return heelAccounts(agent, wait);
  }

  /** How the wait ended: nothing to wait on, something changed, or the window closed. */
  async function waitForChange(agent: AuthenticatedAgent, held: Held): Promise<AccountsWait> {
    const before = watched(agent);
    if (before.waiting === "") return NOTHING_WAITING;
    const started = Date.now();
    const holding = canHold(held);
    const changed = await hold(held, () => watched(agent).key !== before.key);
    if (changed) return ACCOUNTS_CHANGED;
    if (holding) return nothingChanged(Date.now() - started);
    return nothingChanged(null);
  }

  /** The accounts this agent asked for that its owner connected in the last day. */
  function justConnected(agent: AuthenticatedAgent, at: Date): Set<string> {
    return new Set(
      connectedAccountIds(
        deps.db,
        agent.orgId,
        agent.agentId,
        new Date(at.getTime() - CONNECTED_NOTE_MS),
      ),
    );
  }

  /** The agent's accounts and what it asked for that still waits. Names only. */
  function heelAccounts(agent: AuthenticatedAgent, wait?: AccountsWait): CallToolResult {
    const at = now();
    const asked = justConnected(agent, at);
    const asks = pendingRequests(deps.db, agent.orgId, agent.ownerId, at).filter(
      (r) => r.agentId === agent.agentId,
    );
    const answer = {
      // First, so the agent reads how the wait ended before the lists.
      ...(wait !== undefined && { wait }),
      accounts: accountsUsableBy(deps.db, agent.orgId, agent.ownerId).map((a) => {
        const entry = { alias: a.alias, service: serviceOf(a.provider), status: a.status };
        // A key it asked for, now working: what the owner can do with other copies of it.
        if (!asked.has(a.id) || a.status !== "active") return entry;
        const next = connectedKeyNote(a.provider, a.alias);
        if (next === null) return entry;
        return { ...entry, next };
      }),
      waiting: {
        connections: asks.flatMap((r) => {
          if (r.kind !== "connection") return [];
          const { alias, provider } = r.details;
          return [{ alias, service: provider, expiresAt: r.expiresAt.toISOString() }];
        }),
        ruleProposals: pendingProposals(deps.db, agent.orgId, agent.ownerId, at)
          // Only its own: heel's suggestions about it aren't the agent's to see.
          .filter((p) => p.agentId === agent.agentId && p.origin === "agent")
          .map((p) => ({ proposalId: p.id, expiresAt: p.expiresAt.toISOString() })),
        ...renameWaiting(asks),
      },
      ...(deps.approvalsUrl !== undefined && { approveAt: deps.approvalsUrl }),
    };
    return jsonResult(answer);
  }

  return { tool: HEEL_ACCOUNTS_TOOL, call: heelAccountsWaiting };
}

/** A remote MCP server's provider id carries heel's own key; the agent sees "mcp". */
function serviceOf(provider: string): string {
  if (isMcpProvider(provider)) return "mcp";
  return provider;
}

/** The name the agent asked for that still waits, if any: only one waits at a time. */
function renameWaiting(asks: readonly RequestRow[]): {
  rename?: { name: string; expiresAt: string };
} {
  const row = asks.find((r) => r.kind === "rename");
  if (row?.kind !== "rename") return {};
  return { rename: { name: row.details.to, expiresAt: row.expiresAt.toISOString() } };
}
