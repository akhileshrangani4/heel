import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import { RequestRenameInput, requestRename } from "../../requests/rename.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";
import type { HeelTool } from "./heel-tools.ts";
import { jsonResult } from "./results.ts";
import type { McpSurfaceDeps } from "./server.ts";

/**
 * `heel_request_rename`, one of heel's own tools: an agent asks its owner
 * for a new name, such as `<hostname>-<client>`. Nothing changes until the
 * owner approves it with a passkey on heel's page.
 */

export const HEEL_REQUEST_RENAME = "heel_request_rename";

export const HEEL_REQUEST_RENAME_TOOL: Tool = {
  name: HEEL_REQUEST_RENAME,
  description:
    "Ask your owner to rename you, for example to <hostname>-<client> so each approval says which machine is asking. " +
    "Your owner sees which of their rules name your old name and your new one, and approves it with a passkey on heel's approval page. " +
    "You keep your name, token and history until then, and your token keeps working after. " +
    "A name that is taken, or was ever used by another agent, is refused at once. Asking again replaces your earlier request.",
  inputSchema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description:
          "The name you want: 1 to 64 letters, digits, '.', '_' or '-', starting with a letter or digit. For example mbp16-claude-code.",
      },
      why: {
        type: "string",
        description: "One plain sentence your owner reads: why this name.",
      },
    },
    required: ["name"],
    additionalProperties: false,
  },
};

/** `heel_request_rename`: stores a request for the agent's owner; the agent keeps its name until then. */
export function heelRenameTool(
  deps: McpSurfaceDeps,
  now: () => Date,
  paused: (agent: AuthenticatedAgent) => unknown,
): HeelTool {
  function call(agent: AuthenticatedAgent, args: Record<string, unknown>): CallToolResult {
    const scope = paused(agent);
    if (scope !== null) return jsonResult({ status: "paused", scope }, true);
    const input = RequestRenameInput.safeParse(args);
    if (!input.success) {
      const problems = input.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      return jsonResult({ status: "invalid", problems }, true);
    }
    const outcome = requestRename(
      deps.db,
      {
        orgId: agent.orgId,
        ownerId: agent.ownerId,
        agentId: agent.agentId,
        agentName: agent.agentName,
      },
      input.data,
      now(),
    );
    if (!outcome.ok) return jsonResult({ status: "refused", problem: outcome.message }, true);
    deps.log.info({ agent: agent.agentName, request: outcome.requestId }, "rename requested");
    deps.onAgentRequest?.(outcome.requestId);
    return jsonResult({
      status: "requested",
      requestId: outcome.requestId,
      ...(deps.approvalsUrl !== undefined && {
        approveAt: new URL(`/requests/${encodeURIComponent(outcome.requestId)}`, deps.approvalsUrl)
          .href,
      }),
      expiresAt: outcome.expiresAt.toISOString(),
      message:
        "Your owner will see this on heel's approval page and can approve it with a passkey. " +
        "You keep your name until then.",
    });
  }
  return { tool: HEEL_REQUEST_RENAME_TOOL, call };
}
