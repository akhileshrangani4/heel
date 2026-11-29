import { parseArgs } from "node:util";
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
        row: (a) => [
          a.id,
          a.agent,
          a.account ?? "",
          a.scope === "exact_call"
            ? "this exact call"
            : a.scope === "rule"
              ? "the rule"
              : "the run",
          a.revokedAt === null
            ? `until ${shortTime(a.expiresAt)}`
            : `revoked ${shortTime(a.revokedAt)}`,
        ],
        empty: "No standing approvals.",
      });
    case "revoke": {
      const id = onePositional(rest, "standing approval id");
      await admin(config, { method: "standing.revoke", params: { id } });
      io.stdout.write(`Revoked standing approval ${id}. It stops matching on the next call.\n`);
      return EXIT.ok;
    }
    default:
      throw new UsageError(
        subcommand === undefined
          ? "missing approvals subcommand"
          : `unknown approvals subcommand "${subcommand}"`,
      );
  }
}
