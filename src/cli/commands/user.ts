import { parseArgs } from "node:util";
import { z } from "zod";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  onePositional,
  parseOrUsage,
  shortTime,
  UsageError,
} from "../common.ts";
import { done, nextHint, paint, warn } from "../style.ts";

const EnrollmentResult = z.object({
  url: z.string(),
  expiresAt: z.string(),
  /** The IdP identity the user signs in as, on a team install. */
  subject: z.string().nullable().default(null),
  activeFrom: z.string().nullable().optional(),
});

function lines(...parts: readonly string[]): string {
  return `${parts.join("\n")}\n`;
}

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
    io.stdout.write(`${done(p, `Cleared the email for "${name}"`)}\n`);
  } else {
    io.stdout.write(`${done(p, `Notifications for "${name}" go to ${address}`)}\n`);
  }
  return EXIT.ok;
}

export async function userCommand(args: string[], io: CliIo): Promise<number> {
  // Each subcommand has its own options, so dispatch before parsing them.
  if (args.find((arg) => !arg.startsWith("-")) === "email") return userEmailCommand(args, io);
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({ args, options: CONFIG_OPTION, allowPositionals: true, strict: true }),
  );
  const [subcommand, ...rest] = positionals;
  const p = paint(io.color === true);
  if (subcommand === "add") {
    const name = onePositional(rest, "name");
    await admin(configFrom(io, values.config), { method: "user.add", params: { name } });
    io.stdout.write(
      lines(done(p, `Added "${name}"`), ...nextHint(p, [`heel user enroll ${name}`])),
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
        "",
        `  ${enrollment.url}`,
        "",
        `  ${p.dim(`It works from ${shortTime(enrollment.activeFrom)} UTC, a day from now; the approval page can cancel it until then.`)}`,
        `  ${p.dim('To add a device now, sign in and use "Add another device" on the approval page.')}`,
      ),
    );
    return EXIT.ok;
  }
  io.stdout.write(
    lines(
      done(p, `Passkey link for "${name}"${signsInAs(enrollment.subject)}`),
      "",
      `  ${enrollment.url}`,
      "",
      `  ${p.dim(`One use, until ${shortTime(enrollment.expiresAt)} UTC. Open it on the device that will hold the passkey.`)}`,
    ),
  );
  return EXIT.ok;
}
