import {
  type CallToolResult,
  ProtocolError,
  ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import type { LastFailedSignIn } from "../../definitions/mcp/upstream-sign-ins.ts";
import { accountsUsableBy } from "../../store/account-access.ts";
import { agentCallRanSince } from "../../store/activity.ts";
import {
  connectedAccounts,
  pendingRequests,
  type RequestRow,
  waitingAskIds,
} from "../../store/agent-requests.ts";
import { pendingProposals } from "../../store/proposals.ts";
import { isMcpProvider } from "../../vault/providers.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";
import { agentStillLive } from "../agent-tokens.ts";
import { CONNECTED_NOTE_MS, connectedKeyNote } from "./connected.ts";
import {
  FIRST_SIGN_IN_WAIT_MS,
  type FirstSignIn,
  firstSignInsWaiting,
  signInNotes,
} from "./first-sign-in.ts";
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
  /** How an account's last sign-in failed, if one did. */
  function lastFailure(accountId: string): LastFailedSignIn | null {
    return deps.signIns?.lastFailure(accountId) ?? null;
  }

  /** The accounts this agent asked for that still wait for their owner's first sign-in. */
  function signInsWaiting(
    agent: AuthenticatedAgent,
    usable: ReturnType<typeof accountsUsableBy>,
    at: Date,
  ): FirstSignIn[] {
    const since = new Date(at.getTime() - FIRST_SIGN_IN_WAIT_MS);
    const connected = connectedAccounts(deps.db, agent.orgId, agent.agentId, since);
    return firstSignInsWaiting(usable, connected, lastFailure, at);
  }

  /**
   * What a held `heel_accounts` watches: what the agent asked for that still
   * waits (a request, or an account's first sign-in), and each account it
   * can use with its status. An account its owner connects another way
   * (`heel connect` for a key, which closes the request), signs in to, or
   * reconnects changes it too, and so does a failed sign-in, even one that
   * fails the same way again.
   */
  function watched(agent: AuthenticatedAgent): { waiting: string; key: string } {
    const at = now();
    const usable = accountsUsableBy(deps.db, agent.orgId, agent.ownerId);
    // Read-only and narrow, as it runs every poll; marking rows expired is left to heelAccounts.
    const waiting = [
      ...waitingAskIds(deps.db, agent.orgId, agent.agentId, at),
      ...signInsWaiting(agent, usable, at).map((s) => s.accountId),
    ]
      .sort()
      .join(",");
    const statuses = usable
      .map((a) => `${a.alias}:${a.status}:${lastFailure(a.id)?.count ?? 0}`)
      .join(",");
    return { waiting, key: `${waiting};${statuses}` };
  }

  /**
   * `heel_accounts` with `wait: true`: held until something this agent
   * asked for is decided or expires, an account it asked for is signed in
   * to or its sign-in fails, or one of its accounts connects or changes, so
   * it learns of a connection or a rule without its person telling it to
   * look again. Nothing waiting answers at once. The answer's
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

  /** The accounts this agent asked for that its owner connected in the last day, with when. */
  function justConnected(agent: AuthenticatedAgent, at: Date): Map<string, Date> {
    const since = new Date(at.getTime() - CONNECTED_NOTE_MS);
    return new Map(
      connectedAccounts(deps.db, agent.orgId, agent.agentId, since).map((c) => [
        c.accountId,
        c.connectedAt,
      ]),
    );
  }

  /**
   * The note an account this agent asked for carries once it works, until a
   * call by this agent on it has run: "just once" holds.
   */
  function keyNote(
    agent: AuthenticatedAgent,
    account: { alias: string; provider: string },
    connectedAt: Date | undefined,
  ): { next?: string } {
    if (connectedAt === undefined) return {};
    const next = connectedKeyNote(account.provider, account.alias);
    if (next === null) return {};
    const ran = agentCallRanSince(deps.db, {
      orgId: agent.orgId,
      agentId: agent.agentId,
      account: account.alias,
      since: connectedAt,
    });
    if (ran) return {};
    return { next };
  }

  /** Where the agent's owner signs in to an account: their Connections page lists only their own. */
  function signInAt(agent: AuthenticatedAgent, account: { ownerId: string }): string | undefined {
    if (account.ownerId !== agent.ownerId) return undefined;
    return deps.connectionsUrl;
  }

  /** The agent's accounts and what it asked for that still waits. Names only. */
  function heelAccounts(agent: AuthenticatedAgent, wait?: AccountsWait): CallToolResult {
    const at = now();
    const asked = justConnected(agent, at);
    const usable = accountsUsableBy(deps.db, agent.orgId, agent.ownerId);
    const asks = pendingRequests(deps.db, agent.orgId, agent.ownerId, at).filter(
      (r) => r.agentId === agent.agentId,
    );
    const answer = {
      // First, so the agent reads how the wait ended before the lists.
      ...(wait !== undefined && { wait }),
      accounts: usable.map((a) => {
        const entry = { alias: a.alias, service: serviceOf(a.provider), status: a.status };
        if (a.status === "sign_in_needed") {
          return { ...entry, ...signInNotes(lastFailure(a.id), signInAt(agent, a)) };
        }
        // A key it asked for, now working: what the owner can do with other copies of it.
        if (a.status !== "active") return entry;
        return { ...entry, ...keyNote(agent, a, asked.get(a.id)) };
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
        signIns: signInsWaiting(agent, usable, at).map((w) => ({
          alias: w.alias,
          service: serviceOf(w.provider),
          until: w.until.toISOString(),
        })),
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
