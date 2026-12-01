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

/** `heel user list` and `heel user remove`. */

type Person = AdminResults["user.list"][number];

/** Pure: how many passkeys, and the addresses they sign for. */
export function passkeysCell(person: Pick<Person, "passkeys">): string {
  const count = person.passkeys.length;
  if (count === 0) return "0";
  const addresses = [...new Set(person.passkeys.map((k) => k.rpId ?? "unknown address"))];
  return `${count} (${addresses.join(", ")})`;
}

function statusOf(person: Person): string {
  if (person.disabled) return "disabled";
  return "active";
}

/** `heel user list [--json]`. */
export async function userListCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, ...JSON_OPTION },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (positionals.length > 1) throw new UsageError(`unexpected argument "${positionals[1]}"`);
  const people = await admin(configFrom(io, values.config), { method: "user.list" });
  return printList(io, values.json, people, {
    headers: ["name", "role", "created", "passkeys", "last used", "status"],
    row: (p) => [
      p.name,
      p.role,
      shortTime(p.createdAt),
      passkeysCell(p),
      shortTime(p.lastUsedAt),
      statusOf(p),
    ],
    empty: "No people yet. Add one: heel user add <name>",
    tint: (column, cell) => {
      if (column === 5 && cell === "disabled") return "red";
      if (column === 5) return "green";
      return null;
    },
  });
}

function plural(n: number, one: string): string {
  if (n === 1) return `${n} ${one}`;
  return `${n} ${one}s`;
}

/** `heel user remove <user> [--yes]`: asks first, unless told yes. */
export async function userRemoveCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, yes: { type: "boolean", short: "y" } },
      allowPositionals: true,
      strict: true,
    }),
  );
  const name = onePositional(positionals.slice(1), "user name");
  const config = configFrom(io, values.config);
  const where = `heel at ${config.home} (${config.publicUrl.origin})`;
  if (values.yes !== true) {
    if (io.askYes === undefined) {
      throw new UsageError("heel user remove asks first; pass --yes to run it without a terminal");
    }
    const sure = await io.askYes(`Remove "${name}", their passkeys and sessions, from ${where}?`);
    if (!sure) {
      io.stderr.write("Nothing was removed.\n");
      return EXIT.ok;
    }
  }
  const removed = await admin(config, { method: "user.remove", params: { name } });
  const p = paint(io.color === true);
  const what = `${plural(removed.passkeys, "passkey")}, ${plural(removed.sessions, "session")}`;
  if (removed.outcome === "deleted") {
    io.stdout.write(lines(done(p, `Removed "${name}" (${what})`), changedHeel(p, config)));
    return EXIT.ok;
  }
  io.stdout.write(
    lines(
      done(p, `Disabled "${name}" (${what})`),
      `  ${p.dim("Their agents and history name them, so they stay, disabled: no sign-in, no approving, and their agents' calls are refused.")}`,
      changedHeel(p, config),
    ),
  );
  return EXIT.ok;
}
