import { parseArgs } from "node:util";
import type { AdminResults } from "../../admin/protocol.ts";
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
import { done, lines, paint } from "../style.ts";

type StandingItem = AdminResults["standing.list"][number];

function scopeWords(scope: string): string {
  if (scope === "exact_call") return "this exact call";
  if (scope === "rule") return "the rule";
  return "the run";
}

function endText(approval: StandingItem): string {
  if (approval.revokedAt === null) return `until ${shortTime(approval.expiresAt)}`;
  return `revoked ${shortTime(approval.revokedAt)}`;
}

export async function approvalsCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, ...JSON_OPTION },
      allowPositionals: true,
      strict: true,
    }),
  );
  const [subcommand, ...rest] = positionals;
  const config = configFrom(io, values.config);
  switch (subcommand) {
    case "list":
      if (rest.length > 0) throw new UsageError(`unexpected argument "${rest[0]}"`);
      return printList(io, values.json, await admin(config, { method: "standing.list" }), {
        headers: ["id", "agent", "account", "covers", "status (UTC)"],
        row: (a) => [a.id, a.agent, a.account ?? "", scopeWords(a.scope), endText(a)],
        empty: "No standing approvals.",
        tint: (column, cell) => {
          if (column !== 4) return null;
          if (cell.startsWith("until")) return "green";
          return "dim";
        },
      });
    case "revoke": {
      const id = onePositional(rest, "standing approval id");
      await admin(config, { method: "standing.revoke", params: { id } });
      const p = paint(io.color === true);
      io.stdout.write(lines(done(p, `Revoked standing approval ${id}`), changedHeel(p, config)));
      return EXIT.ok;
    }
    default:
      if (subcommand === undefined) throw new UsageError("missing approvals subcommand");
      throw new UsageError(`unknown approvals subcommand "${subcommand}"`);
  }
}
