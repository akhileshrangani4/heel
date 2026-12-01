import {
  type CallToolResult,
  createMcpHandler,
  type McpHttpHandler,
  ProtocolError,
  ProtocolErrorCode,
  Server,
} from "@modelcontextprotocol/server";
import type { BackgroundRunner } from "../../codemode/background.ts";
import type { Sealer } from "../../codemode/parking.ts";
import type { CodeWorker } from "../../codemode/worker.ts";
import type { LearningThreshold } from "../../core/learning.ts";
import type { RuleSet } from "../../core/rules/evaluate.ts";
import { RUN_ID_META_KEY } from "../../core/run-id.ts";
import type { SignInOutcomes } from "../../definitions/mcp/upstream-sign-ins.ts";
import type { Logger } from "../../log.ts";
import { approvalStatusForAgent } from "../../store/approvals.ts";
import type { HeelDb } from "../../store/db.ts";
import { findAccount } from "../../store/directory.ts";
import type { PauseStore } from "../../store/pauses.ts";
import { isMcpProvider } from "../../vault/providers.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";
import { agentStillLive } from "../agent-tokens.ts";
import type { Pipeline } from "../pipeline/pipeline.ts";
import type { DefinitionRegistry } from "../pipeline/ports.ts";
import type { SandboxSlots } from "../sandbox-slots.ts";
import { noteClient } from "./client-info.ts";
import { codeMode } from "./code-mode.ts";
import { heelTools } from "./heel-tools.ts";
import { toolLister } from "./listing.ts";
import { splitDirectName, takeReason } from "./names.ts";
import { decisionResult, toolResult, usedDecision, withExpiryNote } from "./results.ts";
import { SETUP_PROMPT_NAME, setupPrompt } from "./setup-prompt.ts";
import { HEEL_STUBS, RUN_CODE } from "./tool-descriptions.ts";
import { type ApprovalWait, type Held, holder, NO_APPROVAL_WAIT } from "./wait.ts";

/**
 * heel's MCP endpoints on the agent plane.
 *
 * The agent was authenticated before the request got here (requireAgent).
 * For each request the SDK builds a fresh low-level `Server` for that agent
 * and scope, which answers two things:
 *
 * - `tools/list`: the tools of the accounts the agent's owner owns, as each
 *   account's definition lists them (a passthrough asks its server now),
 *   plus heel's own tools (heel-tools.ts);
 * - `tools/call`: every call goes through the decision pipeline as one
 *   `Call` with `surface: "mcp"`; heel answers its own tools itself.
 */

/** Which tools a request sees: one account's, or every account's prefixed. */
export type McpScope =
  | { kind: "account"; alias: string }
  | { kind: "direct" }
  /** Bare `/mcp`: code mode's `run_code` and `heel_stubs`. */
  | { kind: "code" };

export interface McpSurfaceDeps {
  db: HeelDb;
  pipeline: Pipeline;
  definitions: DefinitionRegistry;
  log: Logger;
  version: string;
  now?: () => Date;
  /** Makes the worker for one script of this agent (the helper path keeps each agent on its own lane). */
  codeWorker?: (agentId: string) => CodeWorker;
  /** How many scripts may run at once, shared with `heel run`; unlimited when absent. */
  slots?: SandboxSlots;
  /** Pauses that stop an agent's proposals too; heel's own store when absent. */
  pauses?: PauseStore;
  /**
   * Saves a script whose call asks for approval, so the agent can resume it;
   * the vault, which seals it. Without it an ask ends the script.
   */
  parking?: { sealer: Sealer };
  /** Called after an agent proposes rules, to tell its owner. */
  onRuleProposal?: (proposalId: string) => void;
  /** The tool names an MCP account's server listed last: a proposed rule naming another is warned about. */
  listedTools?: (accountId: string) => readonly string[] | null;
  /** For `heel_history`: the rules in force, and when heel suggests rules (null: never). */
  learning?: { rules: { readonly set: RuleSet | null }; threshold: LearningThreshold | null };
  /** Called after an agent asks for a connection, to tell its owner. */
  onAgentRequest?: (requestId: string) => void;
  /** heel's approval page, named in the setup prompt; the prompt says "heel's approval page" without it. */
  approvalsUrl?: string;
  /** heel's Connections page, where an owner signs in to an account. */
  connectionsUrl?: string;
  /** How owners' last sign-ins ended; heel_accounts reports a failed one. */
  signIns?: SignInOutcomes;
  /** How long a call that needs approval is held open for its decision; not at all when absent. */
  approvalWait?: ApprovalWait;
}

export interface McpSurface {
  /** Whether bare `/mcp` serves code mode: only with a sandboxed worker. */
  readonly codeMode: boolean;
  /** Background scripts, when code mode and parking are on. */
  readonly background: BackgroundRunner | null;
  /** Serves one MCP request for an authenticated agent. */
  serve(request: Request, agent: AuthenticatedAgent, scope: McpScope): Promise<Response>;
  close(): Promise<void>;
}

/** What a held call tells the client while it waits. */
const WAITING_NOTE = "Waiting for approval on heel's approval page.";

export function createMcpSurface(deps: McpSurfaceDeps): McpSurface {
  const now = deps.now ?? (() => new Date());
  const approvalWait = deps.approvalWait ?? NO_APPROVAL_WAIT;
  const { hold, canHold } = holder(approvalWait);
  /**
   * Each tools/call in flight, by agent token and JSON-RPC id, so a client's
   * `notifications/cancelled` (which arrives as its own request, to another
   * server) stops a held call: approved later, it then doesn't run unseen.
   * Two sessions on one token can use the same id; a cancel then can't tell
   * which call it meant, so it stops neither.
   */
  const inFlight = new Map<string, Set<AbortController>>();
  const flightKey = (tokenId: string, requestId: string | number) =>
    `${tokenId}\0${typeof requestId}:${requestId}`;

  /** Whether an approval this agent asked for has been decided (or has expired). */
  function approvalDecided(agent: AuthenticatedAgent, approvalId: string): boolean {
    const status = approvalStatusForAgent(deps.db, agent, approvalId, now());
    return status !== "pending";
  }

  const { background, heelStubs, runCodeHeld } = codeMode({ deps, now, hold, approvalDecided });

  // heel's own tools: listed last on every scope, and answered before any account's.
  const heel = heelTools({ deps, now, background, hold, canHold });
  const listTools = toolLister(deps, heel);

  async function callTool(
    agent: AuthenticatedAgent,
    scope: McpScope,
    params: {
      name: string;
      arguments?: Record<string, unknown> | undefined;
      _meta?: Record<string, unknown> | undefined;
    },
    held: Held,
  ): Promise<CallToolResult> {
    const args = params.arguments ?? {};
    const own = heel.get(params.name);
    if (own !== undefined) return own.call(agent, args, held);
    if (scope.kind === "code") {
      if (params.name === RUN_CODE)
        return runCodeHeld(agent, args, params._meta?.[RUN_ID_META_KEY], held);
      if (params.name === HEEL_STUBS) return heelStubs(agent, args);
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${params.name}`);
    }
    const target = targetOf(scope, params.name);
    if (target === null) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${params.name}`);
    }
    // The agent's reason travels beside the call, never inside it.
    const { args: callArgs, reason } = takeReason(args);
    const run = (noAsk: boolean) =>
      deps.pipeline.run({
        agent,
        surface: "mcp",
        account: target.alias,
        tool: target.tool,
        args: callArgs,
        runId: params._meta?.[RUN_ID_META_KEY],
        ...(reason !== undefined && { reason }),
        ...(noAsk && { noAsk }),
      });
    // The pipeline already checked the account; this only tells a native tool from a passthrough.
    const account = findAccount(deps.db, agent.orgId, target.alias);
    const label = {
      account: target.alias,
      tool: target.tool,
      native: account !== null && !isMcpProvider(account.provider),
    };
    let result = await run(false);
    if (result.status === "pending") {
      const { approvalId } = result;
      const decided = await hold(held, () => approvalDecided(agent, approvalId));
      // Revoked, disabled or expired while it waited: nothing more runs for it.
      if (decided && agentStillLive(deps.db, agent, now())) {
        if (approvalStatusForAgent(deps.db, agent, approvalId, now()) === "executed") {
          return decisionResult(usedDecision(approvalId, label));
        }
        // Once, on this decision: it runs on the approval, or gets the denial or expiry. An
        // identical call that used the approval first leaves this one denied, never a new request.
        result = await run(true);
      }
    }
    return toolResult(result, label);
  }

  const handler: McpHttpHandler = createMcpHandler(({ authInfo }) => {
    const context = authInfo?.extra as { agent: AuthenticatedAgent; scope: McpScope } | undefined;
    // `serve` always passes these; reaching here without them is a bug in heel, not a caller error.
    if (context === undefined) throw new Error("MCP request reached the server without an agent");
    const { agent, scope } = context;
    const server = new Server(
      { name: "heel", version: deps.version },
      { capabilities: { tools: {}, prompts: {}, logging: {} } },
    );
    server.setRequestHandler("tools/list", async () => ({ tools: await listTools(agent, scope) }));
    // The setup prompt: in Claude Code, /mcp__heel__setup.
    server.setRequestHandler("prompts/list", async () => ({
      prompts: [
        {
          name: SETUP_PROMPT_NAME,
          title: "Put my services behind heel",
          description:
            "Find the services you use, agree on rules for them, ask heel to connect each, then help replace the raw keys. Everything waits for your passkey.",
        },
      ],
    }));
    server.setRequestHandler("prompts/get", async (request) => {
      if (request.params.name !== SETUP_PROMPT_NAME) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `Unknown prompt: ${request.params.name}`,
        );
      }
      return {
        description: "Put my services behind heel",
        messages: [
          {
            role: "user" as const,
            content: { type: "text" as const, text: setupPrompt(deps.approvalsUrl ?? null) },
          },
        ],
      };
    });
    // A cancel for one of this agent's calls in flight stops it (see inFlight).
    server.setNotificationHandler("notifications/cancelled", (notification) => {
      const { requestId } = notification.params;
      if (requestId === undefined) return;
      const calls = inFlight.get(flightKey(agent.tokenId, requestId));
      if (calls?.size === 1) for (const call of calls) call.abort();
    });
    server.setRequestHandler("tools/call", async (request, ctx) => {
      // The SDK hands the request's `_meta` (and its progress token) on the context.
      const progressToken = ctx.mcpReq._meta?.progressToken;
      const started = Date.now();
      const cancel = new AbortController();
      const key = flightKey(agent.tokenId, ctx.mcpReq.id);
      const sharing = inFlight.get(key) ?? new Set<AbortController>();
      sharing.add(cancel);
      inFlight.set(key, sharing);
      const held: Held = {
        agentId: agent.agentId,
        signal: AbortSignal.any([ctx.mcpReq.signal, cancel.signal]),
        until: Date.now() + approvalWait.windowMs(agent.clientName ?? null),
        // Progress when the client asked for it, else a log line: either keeps the stream open.
        beat: () => {
          if (progressToken === undefined) {
            return ctx.mcpReq.notify({
              method: "notifications/message",
              params: { level: "info", logger: "heel", data: WAITING_NOTE },
            });
          }
          return ctx.mcpReq.notify({
            method: "notifications/progress",
            params: {
              progressToken,
              // Milliseconds since the call came in: only ever goes up, across every wait.
              progress: Date.now() - started,
              message: WAITING_NOTE,
            },
          });
        },
      };
      try {
        return withExpiryNote(
          await callTool(agent, scope, request.params, held),
          agent,
          deps.now?.() ?? new Date(),
        );
      } finally {
        sharing.delete(cancel);
        if (sharing.size === 0 && inFlight.get(key) === sharing) inFlight.delete(key);
      }
    });
    return server;
  });

  return {
    codeMode: deps.codeWorker !== undefined,
    background,
    serve: async (request, agent, scope) => {
      // This request goes by the name it carries, so its first call is held as long as later ones.
      const current = { ...agent, clientName: await noteClient(deps.db, request, agent) };
      return handler.fetch(request, {
        // Pass-through to the factory; the SDK never reads it as a credential.
        authInfo: {
          token: agent.agentId,
          clientId: agent.agentId,
          scopes: [],
          extra: { agent: current, scope },
        },
      });
    },
    close: async () => {
      await background?.close();
      await handler.close();
    },
  };
}

/** On an account's surface a tool is named bare; on the direct surface, `<alias>__<tool>`. */
function targetOf(scope: McpScope, name: string): { alias: string; tool: string } | null {
  if (scope.kind === "account") return { alias: scope.alias, tool: name };
  return splitDirectName(name);
}
