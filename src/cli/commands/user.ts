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
  UsageError,
} from "../common.ts";

const EnrollmentResult = z.object({
  url: z.string(),
  expiresAt: z.string(),
  /** The IdP identity the user signs in as, on a team install. */
  subject: z.string().nullable().default(null),
  activeFrom: z.string().nullable().optional(),
});

/** `heel user email <user> <address>` or `heel user email <user> --clear`. */
function signsInAs(subject: string | null): string {
  if (subject === null) return "";
  return ` (signs in as ${subject})`;
}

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
  if (address === undefined) {
    io.stdout.write(`Cleared the email for "${name}".\n`);
  } else {
    io.stdout.write(
      `Notifications for "${name}" go to ${address} (email and Slack, when configured).\n`,
    );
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
  if (subcommand === "add") {
    const name = onePositional(rest, "name");
    await admin(configFrom(io, values.config), { method: "user.add", params: { name } });
    io.stdout.write(
      `Added "${name}". Next, make their passkey link: heel user enroll ${name}\n` +
        "(or from the People page in the web app).\n",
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
      `"${name}" already has a passkey, so this is a recovery link. It works from ${enrollment.activeFrom}\n` +
        `(a day from now), and the approval page shows it with a way to cancel it until then:\n` +
        `${enrollment.url}\n` +
        'To add a device right away instead, sign in with your passkey and use "Add another device" on the approval page.\n',
    );
    return EXIT.ok;
  }
  io.stdout.write(
    `Enrollment link for "${name}"${signsInAs(enrollment.subject)} (one use, valid until ${enrollment.expiresAt}):\n` +
      `${enrollment.url}\n` +
      "Open it on the device that will hold the passkey. A newer link replaces this one.\n",
  );
  return EXIT.ok;
}
