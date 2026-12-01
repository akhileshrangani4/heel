import { parseArgs } from "node:util";
import { z } from "zod";
import type { AdminRequest, AdminResults } from "../../admin/protocol.ts";
import type { HeelConfig } from "../../config/resolve.ts";
import { hashAgentToken } from "../../gateway/agent-tokens.ts";
import { agentMcpUrl, agentPlaneUrl } from "../../gateway/mcp-url.ts";
import { addedText, forgotText, renamedText, rotatedText, workdirText } from "../agent-output.ts";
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
  changedHeel,
  configFrom,
  EXIT,
  JSON_OPTION,
  onePositional,
  parseOrUsage,
  printList,
  shortTime,
  UsageError,
} from "../common.ts";
import { done, paint } from "../style.ts";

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
    paint: paint(io.color === true),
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
  return forgotText(paint(io.color === true), name, why, clearHeelRunEnv(held.path));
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
  const p = paint(io.color === true);
  switch (subcommand) {
    case "add": {
      const name = onePositional(rest, "agent name");
      const params = {
        name,
        ...(values.owner !== undefined && { owner: values.owner }),
        ...expiry,
      };
      const issued = IssuedAgentResult.parse(await admin(config, { method: "agent.add", params }));
      const client = await clientStep(io, config, values.client, issued, false);
      io.stdout.write(addedText(p, issued, targetOf(config).mcpUrl, client));
      io.stdout.write(`${changedHeel(p, config)}\n`);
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
      const set = request.method === "agent.workdirs";
      io.stdout.write(workdirText(p, name, workRoots, set));
      if (set) io.stdout.write(`${changedHeel(p, config)}\n`);
      return EXIT.ok;
    }
    case "rotate": {
      const name = onePositional(rest, "agent name");
      const issued = IssuedAgentResult.parse(
        await admin(config, { method: "agent.rotate", params: { name, ...expiry } }),
      );
      const client = await clientStep(io, config, values.client, issued, true);
      const forgot = await forgetOldTokenUnlessSet(io, config, issued.name, client);
      io.stdout.write(rotatedText(p, issued, client) + forgot);
      io.stdout.write(`${changedHeel(p, config)}\n`);
      return EXIT.ok;
    }
    case "revoke": {
      const name = onePositional(rest, "agent name");
      await admin(config, { method: "agent.revoke", params: { name } });
      const forgot = await forgetOldToken(io, config, name, "its revoked token");
      io.stdout.write(
        `${done(p, `Revoked agent "${name}". Its next call is refused.`)}\n${changedHeel(p, config)}\n${forgot}`,
      );
      return EXIT.ok;
    }
    case "rename": {
      const [from, to, ...extra] = rest;
      if (from === undefined || to === undefined) {
        throw new UsageError("usage: heel agent rename <old> <new>");
      }
      if (extra.length > 0) throw new UsageError(`unexpected argument "${extra[0]}"`);
      await admin(config, { method: "agent.rename", params: { name: from, to } });
      io.stdout.write(renamedText(p, from, to));
      io.stdout.write(`${changedHeel(p, config)}\n`);
      return EXIT.ok;
    }
    case "list": {
      if (rest.length > 0) throw new UsageError(`unexpected argument "${rest[0]}"`);
      return printList(io, values.json, await admin(config, { method: "agent.list" }), {
        headers: ["name", "owner", "status", "token expires (UTC)", "added (UTC)"],
        row: (a) => [a.name, a.owner, agentState(a), tokenExpiry(a), shortTime(a.createdAt)],
        empty: "No agents yet. Add one: heel agent add <name>",
        statusColumns: [2],
      });
    }
    default:
      if (subcommand === undefined) throw new UsageError("missing agent subcommand");
      throw new UsageError(`unknown agent subcommand "${subcommand}"`);
  }
}
