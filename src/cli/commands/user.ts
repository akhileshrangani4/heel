import { parseArgs } from "node:util";
import { z } from "zod";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  changedHeel,
  configFrom,
  EXIT,
  onePositional,
  parseOrUsage,
  shortTime,
  UsageError,
} from "../common.ts";
import { qrFor } from "../qr.ts";
import { done, lines, nextHint, paint, warn } from "../style.ts";
import { userListCommand, userRemoveCommand } from "./user-manage.ts";

const EnrollmentResult = z.object({
  url: z.string(),
  expiresAt: z.string(),
  /** The IdP identity the user signs in as, on a team install. */
  subject: z.string().nullable().default(null),
  activeFrom: z.string().nullable().optional(),
});

function signsInAs(subject: string | null): string {
  if (subject === null) return "";
  return ` (signs in as ${subject})`;
}

/** `heel user email <user> <address>` or `heel user email <user> --clear`. */
async function userEmailCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, clear: { type: "boolean" } },
      allowPositionals: true,
      strict: true,
    }),
  );
  const [, name, address, ...extra] = positionals;
  if (name === undefined) throw new UsageError("missing user name");
  if (extra.length > 0 || (address === undefined) === (values.clear !== true)) {
    throw new UsageError("give either an email address or --clear");
  }
  const config = configFrom(io, values.config);
  await admin(config, { method: "user.email", params: { name, email: address ?? null } });
  const p = paint(io.color === true);
  if (address === undefined) {
    io.stdout.write(lines(done(p, `Cleared the email for "${name}"`), changedHeel(p, config)));
  } else {
    io.stdout.write(
      lines(done(p, `Notifications for "${name}" go to ${address}`), changedHeel(p, config)),
    );
  }
  return EXIT.ok;
}

export async function userCommand(args: string[], io: CliIo): Promise<number> {
  // Each subcommand has its own options, so dispatch before parsing them.
  const sub = args.find((arg) => !arg.startsWith("-"));
  if (sub === "email") return userEmailCommand(args, io);
  if (sub === "list") return userListCommand(args, io);
  if (sub === "remove") return userRemoveCommand(args, io);
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({ args, options: CONFIG_OPTION, allowPositionals: true, strict: true }),
  );
  const [subcommand, ...rest] = positionals;
  const p = paint(io.color === true);
  if (subcommand === "add") {
    const name = onePositional(rest, "name");
    const config = configFrom(io, values.config);
    await admin(config, { method: "user.add", params: { name } });
    io.stdout.write(
      lines(
        done(p, `Added "${name}"`),
        changedHeel(p, config),
        ...nextHint(p, [`heel user enroll ${name}`]),
      ),
    );
    return EXIT.ok;
  }
  if (subcommand !== "enroll") {
    if (subcommand === undefined) throw new UsageError("missing user subcommand");
    throw new UsageError(`unknown user subcommand "${subcommand}"`);
  }
  const name = onePositional(rest, "user name");
  const config = configFrom(io, values.config);
  const enrollment = EnrollmentResult.parse(
    await admin(config, { method: "user.enroll", params: { name } }),
  );
  if (enrollment.activeFrom) {
    io.stdout.write(
      lines(
        warn(p, `"${name}" already has a passkey, so this is a recovery link`),
        changedHeel(p, config),
        "",
        `  ${enrollment.url}`,
        "",
        ...qrFor(io, p, enrollment.url),
        `  ${p.dim(`It works from ${shortTime(enrollment.activeFrom)} UTC, a day from now; the approval page can cancel it until then.`)}`,
        `  ${p.dim('To add a device now, sign in and use "Add another device" on the approval page.')}`,
      ),
    );
    return EXIT.ok;
  }
  io.stdout.write(
    lines(
      done(p, `Passkey link for "${name}"${signsInAs(enrollment.subject)}`),
      changedHeel(p, config),
      "",
      `  ${enrollment.url}`,
      "",
      ...qrFor(io, p, enrollment.url),
      `  ${p.dim(`One use, until ${shortTime(enrollment.expiresAt)} UTC. Open it on the device that will hold the passkey.`)}`,
    ),
  );
  return EXIT.ok;
}
