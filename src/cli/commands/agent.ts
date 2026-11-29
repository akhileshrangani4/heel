import { parseArgs } from "node:util";
import { z } from "zod";
import type { AdminRequest } from "../../admin/protocol.ts";
import { agentMcpUrl } from "../../gateway/mcp-url.ts";
import { AGENT_CLIENTS, type ClientResult, connectClient, isAgentClient } from "../clients.ts";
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

/** `--expires 30d`, `--expires 90`, or `--expires never` (null). */
function expiresFlag(text: string): number | null {
  if (text === "never") return null;
  const days = /^(\d{1,4})d?$/.exec(text);
  const n = days === null ? Number.NaN : Number(days[1]);
  if (!Number.isInteger(n) || n < 1 || n > 3650) {
    throw new UsageError(
      `--expires takes a number of days (such as 30d or 90d) or never, not "${text}"`,
    );
  }
  return n;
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
  client: string | undefined,
  url: string,
  issued: { name: string; token: string },
  replace: boolean,
): Promise<ClientResult | null> {
  if (client === undefined || !isAgentClient(client)) return null;
  return connectClient(client, url, issued.token, issued.name, {
    exec: io.exec,
    replace,
  });
}

/** Pure: the token line; when the token went straight into an app, it says so instead. */
export function tokenLine(
  token: string,
  client: { tokenShown: boolean } | null,
  label: string,
): string {
  if (client === null || client.tokenShown) return `${label}: ${token}\n`;
  return "Token: in Claude Code's config only, not shown here (heel keeps only its hash)\n";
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
  const expiry = values.expires === undefined ? {} : { expiresInDays: expiresFlag(values.expires) };
  const config = configFrom(io, values.config);
  switch (subcommand) {
    case "add": {
      const name = onePositional(rest, "agent name");
      const params = {
        name,
        ...(values.owner === undefined ? {} : { owner: values.owner }),
        ...expiry,
      };
      const issued = IssuedAgentResult.parse(await admin(config, { method: "agent.add", params }));
      const url = agentMcpUrl(config.listen.agent, config.agentPublicUrl);
      const client = await clientStep(io, values.client, url, issued, false);
      io.stdout.write(
        `Added agent "${issued.name}".\n` +
          tokenLine(issued.token, client, "Token (shown once; heel keeps only its hash)") +
          `${expiresLine(issued.name, issued.expiresAt)}\n` +
          `MCP URL: ${url}\n` +
          (client === null ? "" : `\n${client.text}\n`),
      );
      return EXIT.ok;
    }
    case "workdir": {
      const [name, ...roots] = rest;
      if (name === undefined) throw new UsageError("missing agent name");
      if (values.clear === true && roots.length > 0) {
        throw new UsageError("give either directories or --clear");
      }
      // No directories lists them; only --clear empties the list.
      const request: AdminRequest =
        values.clear === true || roots.length > 0
          ? { method: "agent.workdirs", params: { name, workRoots: roots } }
          : { method: "agent.workdirs.list", params: { name } };
      const { workRoots } = WorkRootsResult.parse(await admin(config, request));
      io.stdout.write(
        workRoots.length === 0
          ? `"${name}" has no workdirs, so heel run refuses its commands.\n` +
              `Add one with: heel agent workdir ${name} <dir>\n`
          : `"${name}" may run commands in:\n${workRoots.map((root) => `  ${root}\n`).join("")}`,
      );
      return EXIT.ok;
    }
    case "rotate": {
      const name = onePositional(rest, "agent name");
      const issued = IssuedAgentResult.parse(
        await admin(config, { method: "agent.rotate", params: { name, ...expiry } }),
      );
      const url = agentMcpUrl(config.listen.agent, config.agentPublicUrl);
      const client = await clientStep(io, values.client, url, issued, true);
      io.stdout.write(
        `Rotated the token for "${issued.name}". The old token no longer works.\n` +
          tokenLine(issued.token, client, "Token (shown once)") +
          `${expiresLine(issued.name, issued.expiresAt)}\n` +
          (client === null ? "" : `\n${client.text}\n`),
      );
      return EXIT.ok;
    }
    case "revoke": {
      const name = onePositional(rest, "agent name");
      await admin(config, { method: "agent.revoke", params: { name } });
      io.stdout.write(`Revoked agent "${name}". Its next call is rejected.\n`);
      return EXIT.ok;
    }
    case "list": {
      if (rest.length > 0) throw new UsageError(`unexpected argument "${rest[0]}"`);
      return printList(io, values.json, await admin(config, { method: "agent.list" }), {
        headers: ["name", "owner", "status", "token expires (UTC)", "added (UTC)"],
        row: (a) => [
          a.name,
          a.owner,
          a.revokedAt === null ? "active" : `revoked ${shortTime(a.revokedAt)}`,
          a.revokedAt !== null || !a.hasToken
            ? ""
            : a.tokenExpiresAt === null
              ? "never"
              : shortTime(a.tokenExpiresAt),
          shortTime(a.createdAt),
        ],
        empty: "No agents yet. Add one: heel agent add <name>",
      });
    }
    default:
      throw new UsageError(
        subcommand === undefined
          ? "missing agent subcommand"
          : `unknown agent subcommand "${subcommand}"`,
      );
  }
}
