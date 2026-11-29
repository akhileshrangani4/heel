import { parseArgs } from "node:util";
import { z } from "zod";
import type { AdminRequest } from "../../admin/protocol.ts";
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

const PauseResult = z.object({ scope: z.string(), created: z.boolean() });

/** Pure: the admin `pause` params for `heel pause`'s flags; exactly one scope must be named. */
export function pauseParams(values: {
  all?: boolean | undefined;
  agent?: string | undefined;
  account?: string | undefined;
  owner?: string | undefined;
}): Extract<AdminRequest, { method: "pause" }>["params"] {
  const named = [
    values.all === true ? ({ scope: "global" } as const) : null,
    values.agent === undefined ? null : ({ scope: "agent", name: values.agent } as const),
    values.account === undefined ? null : ({ scope: "account", name: values.account } as const),
    values.owner === undefined ? null : ({ scope: "owner", name: values.owner } as const),
  ].filter((scope) => scope !== null);
  const [only, ...extra] = named;
  if (only === undefined || extra.length > 0) {
    throw new UsageError("name exactly one of --all, --agent, --account or --owner");
  }
  return only;
}

/**
 * `heel pause`. One command, no passkey: pausing can only stop calls.
 * There is no `heel resume`; resuming needs a passkey on the page.
 */
export async function pauseCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: {
        ...JSON_OPTION,
        ...CONFIG_OPTION,
        all: { type: "boolean" },
        agent: { type: "string" },
        account: { type: "string" },
        owner: { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  const config = configFrom(io, values.config);
  if (positionals.length > 0) {
    if (onePositional(positionals, "pause subcommand") !== "list") {
      throw new UsageError(`unknown pause subcommand "${positionals[0]}"`);
    }
    const { all, agent, account, owner } = values;
    if (all !== undefined || [agent, account, owner].some((v) => v !== undefined)) {
      throw new UsageError("pause list takes no scope flags");
    }
    return printList(io, values.json, await admin(config, { method: "pause.list" }), {
      headers: ["scope", "what", "since (UTC)", "by"],
      row: (p) => [
        p.scope === "global" ? "all" : p.scope,
        p.targetName,
        shortTime(p.pausedAt),
        p.pausedBy,
      ],
      empty: "Nothing is paused.",
    });
  }
  const params = pauseParams(values);
  const paused = PauseResult.parse(await admin(config, { method: "pause", params }));
  const what = params.scope === "global" ? "everything" : `${params.scope} "${params.name}"`;
  io.stdout.write(
    paused.created
      ? `Paused ${what}. Calls in scope return paused until someone resumes it with a passkey.\n`
      : `Already paused: ${what}.\n`,
  );
  return EXIT.ok;
}

/**
 * Resuming needs a passkey, so the CLI can't do it: an agent that can run
 * `heel` on the host could otherwise lift a pause meant to stop it. Say where
 * to go instead of "unknown command".
 */
export function resumeHint(io: CliIo): number {
  let where = "the Pause page";
  try {
    where = new URL("pause", configFrom(io, undefined).publicUrl.href.replace(/\/?$/, "/")).href;
  } catch {
    // No readable heel.yaml here: name the page without its address.
  }
  io.stderr.write(
    `heel: resuming needs your passkey, so it happens on the approval page: ${where}\n` +
      "List what is paused with: heel pause list\n",
  );
  return EXIT.usage;
}
