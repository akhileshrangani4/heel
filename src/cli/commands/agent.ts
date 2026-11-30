import { parseArgs } from "node:util";
import { z } from "zod";
import type { AdminRequest, AdminResults } from "../../admin/protocol.ts";
import type { HeelConfig } from "../../config/resolve.ts";
import { hashAgentToken } from "../../gateway/agent-tokens.ts";
import { agentMcpUrl, agentPlaneUrl } from "../../gateway/mcp-url.ts";
import { clearHeelRunEnv, settingsToken } from "../claude-settings.ts";
import {
  AGENT_CLIENTS,
  type ClientResult,
  type ClientTarget,
  connectClient,
  isAgentClient,
} from "../clients.ts";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  JSON_OPTION,
  onePositional,
  parseOrUsage,
  printList,
  shortTime,
  UsageError,
} from "../common.ts";

const IssuedAgentResult = z.object({
  name: z.string(),
  token: z.string(),
  expiresAt: z.string().nullable().default(null),
});

const WorkRootsResult = z.object({ name: z.string(), workRoots: z.array(z.string()) });

type AgentListItem = AdminResults["agent.list"][number];

/** `--expires 30d`, `--expires 90`, or `--expires never` (null). */
function expiresFlag(text: string): number | null {
  if (text === "never") return null;
  // No match is NaN, which the check below refuses.
  const n = Number(/^(\d{1,4})d?$/.exec(text)?.[1]);
  if (!Number.isInteger(n) || n < 1 || n > 3650) {
    throw new UsageError(
      `--expires takes a number of days (such as 30d or 90d) or never, not "${text}"`,
    );
  }
  return n;
}

function expiryParams(text: string | undefined): { expiresInDays?: number | null } {
  if (text === undefined) return {};
  return { expiresInDays: expiresFlag(text) };
}

function clientText(client: ClientResult | null): string {
  if (client === null) return "";
  return `\n${client.text}\n`;
}

/** No directories lists them; only --clear empties the list. */
function workdirsRequest(name: string, roots: string[], clear: boolean): AdminRequest {
  if (clear || roots.length > 0) {
    return { method: "agent.workdirs", params: { name, workRoots: roots } };
  }
  return { method: "agent.workdirs.list", params: { name } };
}

function agentState(agent: AgentListItem): string {
  if (agent.revokedAt === null) return "active";
  return `revoked ${shortTime(agent.revokedAt)}`;
}

function tokenExpiry(agent: AgentListItem): string {
  if (agent.revokedAt !== null || !agent.hasToken) return "";
  if (agent.tokenExpiresAt === null) return "never";
  return shortTime(agent.tokenExpiresAt);
}

/** Pure: the line `heel agent add` and `rotate` print about the new token's expiry. */
export function expiresLine(name: string, expiresAt: string | null): string {
  if (expiresAt === null) {
    return (
      "Expires: never (--expires never). Rotate it if it may have leaked: heel agent rotate " + name
    );
  }
  return `Expires: ${expiresAt.slice(0, 10)}. Before then, get a new one with: heel agent rotate ${name}`;
}

/** `--client` for add and rotate: adds heel to that app, or null without the flag. */
async function clientStep(
  io: CliIo,
  config: HeelConfig,
  client: string | undefined,
  issued: { name: string; token: string },
  replace: boolean,
): Promise<ClientResult | null> {
  if (client === undefined || !isAgentClient(client)) return null;
  const held = await heldToken(io, config);
  return connectClient(client, targetOf(config), issued.token, issued.name, {
    exec: io.exec,
    replace,
    settingsPath: io.claudeSettings,
    heldBy: held?.owner ?? null,
  });
}

/** The HEEL_TOKEN in Claude Code's settings and the agent it belongs to (null: none heel knows). */
async function heldToken(
  io: CliIo,
  config: HeelConfig,
): Promise<{ path: string; owner: string | null } | null> {
  const path = io.claudeSettings;
  if (path === undefined) return null;
  const token = settingsToken(path);
  if (token === null) return null;
  const { name } = await admin(config, {
    method: "agent.tokenOwner",
    params: { tokenHash: hashAgentToken(token) },
  });
  return { path, owner: name };
}

function targetOf(config: HeelConfig): ClientTarget {
  return {
    mcpUrl: agentMcpUrl(config.listen.agent, config.agentPublicUrl),
    runUrl: agentPlaneUrl(config.listen.agent, config.agentPublicUrl),
  };
}

/**
 * After `rotate` (unless the new token went into Claude Code's settings) or
 * `revoke`: when those settings hold this agent's old token, heel run's two
 * variables come out, so they never point at a dead token. Another agent's
 * token, or one heel doesn't know, stays.
 */
async function forgetOldToken(
  io: CliIo,
  config: HeelConfig,
  name: string,
  why: string,
): Promise<string> {
  const held = await heldToken(io, config);
  if (held === null || held.owner !== name) return "";
  const cleared = clearHeelRunEnv(held.path);
  if (!cleared.ok) {
    return `\nClaude Code's settings still hold ${why} as HEEL_TOKEN, and heel couldn't remove it (${cleared.message}).\n`;
  }
  return (
    `\nRemoved HEEL_TOKEN and HEEL_URL from Claude Code's settings (${held.path}): they held ${why}.\n` +
    `Restart Claude Code to drop them from its commands. To give it a new token for MCP and heel run:\n` +
    `  heel agent rotate ${name} --client claude-code\n`
  );
}

async function forgetOldTokenUnlessSet(
  io: CliIo,
  config: HeelConfig,
  name: string,
  client: ClientResult | null,
): Promise<string> {
  if (client?.runEnvSet === true) return "";
  return forgetOldToken(io, config, name, "its old token");
}

/** Pure: the token line; when the token went straight into an app, it says so instead. */
export function tokenLine(
  token: string,
  client: { tokenShown: boolean } | null,
  label: string,
): string {
  if (client === null || client.tokenShown) return `${label}: ${token}\n`;
  return "Token: in Claude Code's config, not shown here (heel keeps only its hash)\n";
}

export async function agentCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: {
        ...CONFIG_OPTION,
        ...JSON_OPTION,
        owner: { type: "string" },
        clear: { type: "boolean" },
        expires: { type: "string" },
        client: { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  const [subcommand, ...rest] = positionals;
  if (values.client !== undefined && subcommand !== "add" && subcommand !== "rotate") {
    throw new UsageError("--client is for heel agent add and heel agent rotate");
  }
  if (values.client !== undefined && !isAgentClient(values.client)) {
    throw new UsageError(`--client is one of ${AGENT_CLIENTS.join(", ")}`);
  }
  if (values.clear === true && subcommand !== "workdir") {
    throw new UsageError("--clear is for heel agent workdir");
  }
  if (values.expires !== undefined && subcommand !== "add" && subcommand !== "rotate") {
    throw new UsageError("--expires is for heel agent add and heel agent rotate");
  }
  const expiry = expiryParams(values.expires);
  const config = configFrom(io, values.config);
  switch (subcommand) {
    case "add": {
      const name = onePositional(rest, "agent name");
      const params = {
        name,
        ...(values.owner !== undefined && { owner: values.owner }),
        ...expiry,
      };
      const issued = IssuedAgentResult.parse(await admin(config, { method: "agent.add", params }));
      const target = targetOf(config);
      const client = await clientStep(io, config, values.client, issued, false);
      io.stdout.write(
        `Added agent "${issued.name}".\n` +
          tokenLine(issued.token, client, "Token (shown once; heel keeps only its hash)") +
          `${expiresLine(issued.name, issued.expiresAt)}\n` +
          `MCP URL: ${target.mcpUrl}\n` +
          clientText(client),
      );
      return EXIT.ok;
    }
    case "workdir": {
      const [name, ...roots] = rest;
      if (name === undefined) throw new UsageError("missing agent name");
      if (values.clear === true && roots.length > 0) {
        throw new UsageError("give either directories or --clear");
      }
      const request = workdirsRequest(name, roots, values.clear === true);
      const { workRoots } = WorkRootsResult.parse(await admin(config, request));
      if (workRoots.length === 0) {
        io.stdout.write(
          `"${name}" has no workdirs, so heel run refuses its commands.\n` +
            `Add one with: heel agent workdir ${name} <dir>\n`,
        );
      } else {
        io.stdout.write(
          `"${name}" may run commands in:\n${workRoots.map((root) => `  ${root}\n`).join("")}`,
        );
      }
      return EXIT.ok;
    }
    case "rotate": {
      const name = onePositional(rest, "agent name");
      const issued = IssuedAgentResult.parse(
        await admin(config, { method: "agent.rotate", params: { name, ...expiry } }),
      );
      const client = await clientStep(io, config, values.client, issued, true);
      const forgot = await forgetOldTokenUnlessSet(io, config, issued.name, client);
      io.stdout.write(
        `Rotated the token for "${issued.name}". The old token no longer works.\n` +
          tokenLine(issued.token, client, "Token (shown once)") +
          `${expiresLine(issued.name, issued.expiresAt)}\n` +
          clientText(client) +
          forgot,
      );
      return EXIT.ok;
    }
    case "revoke": {
      const name = onePositional(rest, "agent name");
      await admin(config, { method: "agent.revoke", params: { name } });
      const forgot = await forgetOldToken(io, config, name, "its revoked token");
      io.stdout.write(`Revoked agent "${name}". Its next call is rejected.\n${forgot}`);
      return EXIT.ok;
    }
    case "rename": {
      const [from, to, ...extra] = rest;
      if (from === undefined || to === undefined) {
        throw new UsageError("usage: heel agent rename <old> <new>");
      }
      if (extra.length > 0) throw new UsageError(`unexpected argument "${extra[0]}"`);
      await admin(config, { method: "agent.rename", params: { name: from, to } });
      io.stdout.write(
        `Renamed "${from}" to "${to}". Its token, grants and history carry over.\n` +
          `Rules that name "${from}" stop matching it. No other agent can take "${from}".\n`,
      );
      return EXIT.ok;
    }
    case "list": {
      if (rest.length > 0) throw new UsageError(`unexpected argument "${rest[0]}"`);
      return printList(io, values.json, await admin(config, { method: "agent.list" }), {
        headers: ["name", "owner", "status", "token expires (UTC)", "added (UTC)"],
        row: (a) => [a.name, a.owner, agentState(a), tokenExpiry(a), shortTime(a.createdAt)],
        empty: "No agents yet. Add one: heel agent add <name>",
      });
    }
    default:
      if (subcommand === undefined) throw new UsageError("missing agent subcommand");
      throw new UsageError(`unknown agent subcommand "${subcommand}"`);
  }
}
