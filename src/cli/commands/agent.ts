import { parseArgs } from "node:util";
import { z } from "zod";
import type { AdminRequest, AdminResults } from "../../admin/protocol.ts";
import type { HeelConfig } from "../../config/resolve.ts";
import { agentMcpUrl, agentPlaneUrl } from "../../gateway/mcp-url.ts";
import {
  type AgentChange,
  type AgentHandoff,
  finishAgent,
  heldTokenHash,
  isAgentChange,
  ownSettings,
} from "../agent-handoff.ts";
import { renamedText, workdirText } from "../agent-output.ts";
import { AGENT_CLIENTS, isAgentClient } from "../clients.ts";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  changedHeel,
  configFrom,
  EXIT,
  heelAt,
  JSON_OPTION,
  onePositional,
  parseOrUsage,
  printList,
  RefusedError,
  shortTime,
  UsageError,
} from "../common.ts";
import { paint } from "../style.ts";

const IssuedAgentResult = z.object({
  name: z.string(),
  token: z.string(),
  expiresAt: z.string().nullable().default(null),
});

const WorkRootsResult = z.object({ name: z.string(), workRoots: z.array(z.string()) });

type AgentListItem = AdminResults["agent.list"][number];

export const AGENT_OPTIONS = {
  ...CONFIG_OPTION,
  ...JSON_OPTION,
  owner: { type: "string" },
  clear: { type: "boolean" },
  expires: { type: "string" },
  client: { type: "string" },
  "held-token-hash": { type: "string" },
} as const;

type AgentValues = ReturnType<typeof parseAgent>["values"];

export function parseAgent(args: readonly string[]) {
  return parseOrUsage(() =>
    parseArgs({ args: [...args], options: AGENT_OPTIONS, allowPositionals: true, strict: true }),
  );
}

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

/** The flags only some subcommands take, checked before anything changes. */
export function checkAgentFlags(values: AgentValues, subcommand: string | undefined, io: CliIo) {
  const issues = subcommand === "add" || subcommand === "rotate";
  if (values.client !== undefined && !issues) {
    throw new UsageError("--client is for heel agent add and heel agent rotate");
  }
  if (values.client !== undefined && !isAgentClient(values.client)) {
    throw new UsageError(`--client is one of ${AGENT_CLIENTS.join(", ")}`);
  }
  if (values.client !== undefined && values.json === true) {
    throw new UsageError("--client and --json don't go together");
  }
  // Root would set up root's app, through any link in the person's home.
  if (values.client !== undefined && io.host?.uid === 0) {
    throw new RefusedError("--client sets up your own app: run this without sudo");
  }
  if (
    values["held-token-hash"] !== undefined &&
    !/^[0-9a-f]{64}$/.test(values["held-token-hash"])
  ) {
    throw new UsageError("--held-token-hash takes a token's SHA-256, in hex");
  }
  if (values["held-token-hash"] !== undefined && values.json !== true) {
    throw new UsageError("--held-token-hash goes with --json");
  }
  if (values.clear === true && subcommand !== "workdir") {
    throw new UsageError("--clear is for heel agent workdir");
  }
  if (values.expires !== undefined && !issues) {
    throw new UsageError("--expires is for heel agent add and heel agent rotate");
  }
}

function targetOf(config: HeelConfig): { mcpUrl: string; runUrl: string } {
  return {
    mcpUrl: agentMcpUrl(config.listen.agent, config.agentPublicUrl),
    runUrl: agentPlaneUrl(config.listen.agent, config.agentPublicUrl),
  };
}

/** heel's side of add, rotate and revoke: the change, and whose token the caller's settings hold. */
async function change(
  config: HeelConfig,
  kind: AgentChange,
  name: string,
  values: AgentValues,
  heldHash: string | null,
): Promise<AgentHandoff> {
  const expiry = expiryParams(values.expires);
  let issued: { name: string; token: string | null; expiresAt: string | null } = {
    name,
    token: null,
    expiresAt: null,
  };
  if (kind === "add") {
    const params = { name, ...(values.owner !== undefined && { owner: values.owner }), ...expiry };
    issued = IssuedAgentResult.parse(await admin(config, { method: "agent.add", params }));
  } else if (kind === "rotate") {
    const params = { name, ...expiry };
    issued = IssuedAgentResult.parse(await admin(config, { method: "agent.rotate", params }));
  } else {
    await admin(config, { method: "agent.revoke", params: { name } });
  }
  let heldBy: string | null = null;
  if (heldHash !== null) {
    const params = { tokenHash: heldHash };
    heldBy = (await admin(config, { method: "agent.tokenOwner", params })).name;
  }
  return { ...issued, ...targetOf(config), heldBy, heel: heelAt(config) };
}

export async function agentCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseAgent(args);
  const [subcommand, ...rest] = positionals;
  checkAgentFlags(values, subcommand, io);
  const config = configFrom(io, values.config);
  const p = paint(io.color === true);
  if (isAgentChange(subcommand)) {
    const name = onePositional(rest, "agent name");
    if (values.json === true) {
      const held = values["held-token-hash"] ?? null;
      const handoff = await change(config, subcommand, name, values, held);
      io.stdout.write(`${JSON.stringify(handoff)}\n`);
      return EXIT.ok;
    }
    const held = heldTokenHash(ownSettings(io));
    const handoff = await change(config, subcommand, name, values, held);
    io.stdout.write(await finishAgent(io, subcommand, handoff, values.client));
    return EXIT.ok;
  }
  switch (subcommand) {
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
