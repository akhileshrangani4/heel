import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import type { BackgroundRunner } from "../../codemode/background.ts";
import { LEARNING_WINDOW_DAYS } from "../../core/learning.ts";
import { rulesNaming } from "../../proposals/names-account.ts";
import { ProposeRulesInput, proposeRules } from "../../proposals/rules.ts";
import { proposalToolWarnings } from "../../proposals/tool-names.ts";
import { keyHelp, RequestConnectionInput, requestConnection } from "../../requests/connection.ts";
import { findRequest, waitingConnectionRequests } from "../../store/agent-requests.ts";
import { approvalStatusForAgent } from "../../store/approvals.ts";
import { historyFor, proposeSuggestion } from "../../store/learning.ts";
import { SqlitePauseStore } from "../../store/pauses.ts";
import { findProposal, waitingAgentProposal } from "../../store/proposals.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";
import { heelAccountsTool } from "./heel-accounts.ts";
import { heelRenameTool } from "./heel-rename.ts";
import { jsonResult } from "./results.ts";
import type { McpSurfaceDeps } from "./server.ts";
import {
  HEEL_HISTORY_TOOL,
  HEEL_PROPOSE_RULES_TOOL,
  HEEL_REQUEST_CONNECTION_TOOL,
  HEEL_STATUS_TOOL,
} from "./tool-descriptions.ts";
import type { Held } from "./wait.ts";

/**
 * heel's own tools, listed last on every MCP scope. heel answers them
 * itself: an account tool by one of these names is never listed or called.
 */

/** One of heel's own tools: how it's listed, and what a call to it answers. */
export interface HeelTool {
  tool: Tool;
  call(
    agent: AuthenticatedAgent,
    args: Record<string, unknown>,
    held: Held,
  ): CallToolResult | Promise<CallToolResult>;
}

/** What heel's own tools use of the surface they're served on. */
export interface HeelToolsContext {
  deps: McpSurfaceDeps;
  now: () => Date;
  /** For `heel_status` on a background script. */
  background: BackgroundRunner | null;
  /** The surface's hold, which `heel_accounts` waits with; true once decided. */
  hold: (held: Held, decided: () => boolean) => Promise<boolean>;
  /** Whether `hold` would hold this call. */
  canHold: (held: Held) => boolean;
}

function refuse(body: Record<string, unknown>): CallToolResult {
  return jsonResult(body, true);
}

/** heel's own tools by name, in the order every scope lists them. */
export function heelTools(context: HeelToolsContext): ReadonlyMap<string, HeelTool> {
  const { deps, now, background } = context;
  const pauses = deps.pauses ?? new SqlitePauseStore();

  /** A pause that covers this agent: it stops what the agent proposes or asks for too. */
  function agentPause(agent: AuthenticatedAgent) {
    return pauses.find(deps.db, {
      orgId: agent.orgId,
      agentId: agent.agentId,
      ownerId: agent.ownerId,
      account: "",
      provider: "",
    });
  }

  /** What heel suggests rules from, read at each call: the rules in force can reload. */
  function learning() {
    return {
      db: deps.db,
      rules: deps.learning?.rules.set ?? null,
      threshold: deps.learning?.threshold ?? null,
    };
  }

  /** The agent's own decided requests and heel's suggestions for it. */
  function heelHistory(agent: AuthenticatedAgent): CallToolResult {
    const { decisions, suggestions } = historyFor(learning(), agent, now());
    const body = {
      window_days: LEARNING_WINDOW_DAYS,
      decisions,
      suggestions: suggestions.map((s) => ({
        suggestion: s.key,
        // Only what heel drew from this agent's own calls: the conditions heel adds from the
        // owner's rule that asked stay with heel, as the owner's file always does.
        decision: s.decision,
        match: s.own,
        evidence: s.evidence,
      })),
      message: historyMessage(suggestions.length),
    };
    return jsonResult(body);
  }

  /**
   * An agent asks for one of heel's suggestions for it by id: heel
   * drafts the rule again from the owner's decisions and places it right
   * before the rule that asked, exactly as the owner's own Review would.
   */
  function proposeSuggestionTool(
    agent: AuthenticatedAgent,
    args: Record<string, unknown>,
  ): CallToolResult {
    const key = args["suggestion"];
    if (typeof key !== "string" || Object.keys(args).length !== 1) {
      return refuse({
        status: "invalid",
        problems: ["suggestion: send only the id of a rule heel_history suggests, as a string"],
      });
    }
    const outcome = proposeSuggestion(
      learning(),
      { orgId: agent.orgId, userId: agent.ownerId },
      key,
      now(),
      agent.agentId,
    );
    if (outcome === null) {
      return refuse({
        status: "invalid",
        problems: ["suggestion: heel_history doesn't suggest that for you now"],
      });
    }
    if (!outcome.ok) return refuse({ status: "invalid", problems: outcome.problems });
    deps.log.info(
      { agent: agent.agentName, proposal: outcome.proposalId },
      "suggested rule proposed",
    );
    deps.onRuleProposal?.(outcome.proposalId);
    const answer = {
      status: "proposed",
      proposalId: outcome.proposalId,
      ...approveAt(`/proposals/${encodeURIComponent(outcome.proposalId)}`),
      expiresAt: outcome.expiresAt.toISOString(),
      message:
        "Your owner will see heel's suggested rule on heel's approval page and can add it with a passkey. " +
        "Nothing changes until then.",
    };
    return jsonResult(answer);
  }

  /** The page where the owner decides, when heel knows its public address. */
  function approveAt(path: string): { approveAt?: string } {
    if (deps.approvalsUrl === undefined) return {};
    return { approveAt: new URL(path, deps.approvalsUrl).href };
  }

  /** Stores a rule proposal for the agent's owner; the target file is never the agent's choice. */
  function proposeRulesTool(
    agent: AuthenticatedAgent,
    args: Record<string, unknown>,
  ): CallToolResult {
    const paused = agentPause(agent);
    if (paused !== null) return refuse({ status: "paused", scope: paused });
    if ("suggestion" in args) return proposeSuggestionTool(agent, args);
    const input = ProposeRulesInput.safeParse(args);
    if (!input.success) {
      return refuse({
        status: "invalid",
        problems: input.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
    }
    const outcome = proposeRules(
      deps.db,
      { orgId: agent.orgId, ownerId: agent.ownerId, agentId: agent.agentId },
      input.data,
      now(),
    );
    if (!outcome.ok) return refuse({ status: "invalid", problems: outcome.problems });
    deps.log.info({ agent: agent.agentName, proposal: outcome.proposalId }, "rules proposed");
    deps.onRuleProposal?.(outcome.proposalId);
    // A connection it already asked for, whose account these rules name: one page, one passkey.
    const rules = findProposal(deps.db, agent.orgId, outcome.proposalId)?.rules ?? [];
    const named = waitingConnectionRequests(deps.db, agent.orgId, agent.agentId, now()).filter(
      (row) => rulesNaming(rules, row.details) !== null,
    );
    const page = named[0];
    const answer = {
      status: "proposed",
      proposalId: outcome.proposalId,
      ...approveAt(proposalPage(outcome.proposalId, page?.id)),
      ...(page !== undefined && { withConnection: page.id }),
      expiresAt: outcome.expiresAt.toISOString(),
      message: proposedMessage(page?.details.alias),
      ...proposalToolWarnings(deps.db, agent, rules, deps.listedTools),
    };
    return jsonResult(answer);
  }

  /** The proposal's own page, or the connection request's when they're approved together. */
  function proposalPage(proposalId: string, requestId: string | undefined): string {
    if (requestId !== undefined) return `/requests/${encodeURIComponent(requestId)}`;
    return `/proposals/${encodeURIComponent(proposalId)}`;
  }

  /** Stores a connection request for the agent's owner; nothing is connected or contacted. */
  function requestConnectionTool(
    agent: AuthenticatedAgent,
    args: Record<string, unknown>,
  ): CallToolResult {
    const paused = agentPause(agent);
    if (paused !== null) return refuse({ status: "paused", scope: paused });
    const input = RequestConnectionInput.safeParse(args);
    if (!input.success) {
      return refuse({
        status: "invalid",
        problems: input.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
    }
    const outcome = requestConnection(
      deps.db,
      { orgId: agent.orgId, ownerId: agent.ownerId, agentId: agent.agentId },
      input.data,
      now(),
    );
    if (!outcome.ok) return refuse({ status: "refused", problem: outcome.message });
    deps.log.info({ agent: agent.agentName, request: outcome.requestId }, "connection requested");
    deps.onAgentRequest?.(outcome.requestId);
    const help = keyHelp(input.data.service, input.data.alias);
    const rules = proposalNaming(agent, outcome.requestId);
    const answer = {
      status: "requested",
      requestId: outcome.requestId,
      ...approveAt(`/requests/${encodeURIComponent(outcome.requestId)}`),
      ...(rules !== null && { withRules: rules }),
      expiresAt: outcome.expiresAt.toISOString(),
      // heel's own fixed text and a command for the owner; never a credential (I-02).
      ...(help !== null && { keyHelp: help }),
      message: requestedMessage(help, rules !== null),
    };
    return jsonResult(answer);
  }

  /** The agent's waiting proposal, when its rules name the account this request asks for. */
  function proposalNaming(agent: AuthenticatedAgent, requestId: string): string | null {
    const request = findRequest(deps.db, agent.orgId, requestId);
    const proposal = waitingAgentProposal(deps.db, agent.orgId, agent.agentId, now());
    if (request?.kind !== "connection" || proposal === null) return null;
    if (rulesNaming(proposal.rules, request.details) === null) return null;
    return proposal.id;
  }

  function heelStatus(agent: AuthenticatedAgent, args: Record<string, unknown>): CallToolResult {
    if (typeof args["script_id"] === "string") {
      const view = background?.view(agent, args["script_id"]) ?? null;
      const answer = view ?? { scriptId: args["script_id"], status: "unknown" };
      return jsonResult(answer as Record<string, unknown>, view === null);
    }
    const approvalId = textArg(args["approval_id"]);
    const status = approvalStatusForAgent(deps.db, agent, approvalId, now());
    return jsonResult({ approvalId, status: status ?? "unknown" }, status === null);
  }

  const tools: HeelTool[] = [
    { tool: HEEL_STATUS_TOOL, call: heelStatus },
    heelAccountsTool(context),
    { tool: HEEL_HISTORY_TOOL, call: heelHistory },
    { tool: HEEL_PROPOSE_RULES_TOOL, call: proposeRulesTool },
    { tool: HEEL_REQUEST_CONNECTION_TOOL, call: requestConnectionTool },
    heelRenameTool(deps, now, agentPause),
  ];
  return new Map(tools.map((entry) => [entry.tool.name, entry]));
}

/** With a waiting proposal that names the account, the request's page approves both. */
const BOTH =
  " approveAt also shows your waiting rules (withRules) and, when heel can add them there, adds them with the same passkey; send only that link.";

const LOGIN_FIRST =
  "With keyHelp.login (GitHub), offer that first: if your owner's gh is logged in (gh auth status, never --show-token), they run keyHelp.login.command on heel's machine, with nothing to make. A fine-grained key is the option for finer control at GitHub (keyHelp.tradeoff). For a key: ";

function requestedMessage(help: ReturnType<typeof keyHelp>, withRules: boolean): string {
  let both = "";
  if (withRules) both = BOTH;
  if (help === null)
    return `Your owner will see this on heel's approval page and can connect it with a passkey. Nothing is connected until then. Once it is, the account's tools appear and your owner's rules decide what you can do.${both}`;
  let login = "";
  if (help.login !== undefined) login = LOGIN_FIRST;
  return `${login}Tell your owner where to make the key (keyHelp.url) and what to give it (keyHelp.permissions). They paste it on heel's approval page (approveAt), or pipe it into keyHelp.command on heel's machine (pbpaste | heel connect ...), so it never shows on screen. Never ask for the key. Nothing is connected until then; once it is, the account's tools appear and your owner's rules decide what you can do.${both}`;
}

function proposedMessage(alias: string | undefined): string {
  const base =
    "Your owner will see this on heel's approval page and can add it with a passkey. " +
    "Nothing changes until then; calls it would allow are still decided as they are now.";
  if (alias === undefined) {
    return `${base} A connection you request next that these rules name shows them too.`;
  }
  return `${base} approveAt is the page for ${alias}, which you asked to connect; when heel can add these there, one passkey does both.`;
}

function historyMessage(suggestions: number): string {
  if (suggestions === 0) {
    return "No rule to suggest yet. Propose one with heel_propose_rules only if your owner keeps approving the same kind of call.";
  }
  return 'To ask for a suggested rule, call heel_propose_rules with {"suggestion": "<its suggestion id>"}. heel writes the rule, adds the conditions of your owner\'s rule that asked, and places it before that rule; nothing changes until your owner adds it with a passkey.';
}

/** A text argument, or "" when the agent sent something else. */
function textArg(value: unknown): string {
  if (typeof value === "string") return value;
  return "";
}
