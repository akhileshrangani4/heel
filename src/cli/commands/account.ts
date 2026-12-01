import { parseArgs } from "node:util";
import { z } from "zod";
import { envDeliveryRefusedOn } from "../../definitions/credential-delivery.ts";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  changedHeel,
  configFrom,
  deliveryFlag,
  EXIT,
  JSON_OPTION,
  parseOrUsage,
  printList,
  readCredential,
  UsageError,
} from "../common.ts";
import { done, paint, type Tone, warn } from "../style.ts";

const ConfiguredAccountResult = z.object({
  alias: z.string(),
  credentialDelivery: z.string().nullable(),
  rotate: z.boolean(),
});

/**
 * `heel account list`, `heel account remove <alias>`,
 * `heel account set <alias> --credential-stdin` (a new key, settings kept),
 * `heel account set <alias> --bin <path>` (a CLI's binary, after an upgrade moved it),
 * `heel account set <alias> --credential-host <host>...
 * [--credential-auth <auth>]`, and sharing:
 * `heel account share|unshare <alias> --user <name> | --group <group>`,
 * `heel account approvers <alias> [--repo <owner/name>] [--user <name>]... [--group <group>]...`
 * (no principals clears that scope), `heel account sharing <alias>`.
 */
const SHARE_METHOD = { share: "account.share", unshare: "account.unshare" } as const;
const SHARE_DONE = { share: "Shared", unshare: "Stopped sharing" } as const;

/** A CLI account whose binary is gone reads as that, whatever its sign-in. */
function accountStatus(account: { status: string; binaryMissing?: string | null }): string {
  if (typeof account.binaryMissing === "string") return "binary missing";
  return statusWord(account.status);
}

/** The fix for each CLI account whose binary is gone; an older heel doesn't say. */
export function binaryMissing(accounts: readonly { binaryMissing?: string | null }[]): string[] {
  return accounts.flatMap((a) => {
    if (typeof a.binaryMissing === "string") return [a.binaryMissing];
    return [];
  });
}

/** Pure: a status cell's colour: ready is green, anything waiting on you amber. */
function statusTone(column: number, cell: string): Tone | null {
  if (column !== 3) return null;
  if (cell === "ready") return "green";
  return "amber";
}

function statusWord(status: string): string {
  if (status === "active") return "ready";
  return status.replaceAll("_", " ");
}

export async function accountCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: {
        ...JSON_OPTION,
        ...CONFIG_OPTION,
        user: { type: "string", multiple: true },
        group: { type: "string", multiple: true },
        repo: { type: "string" },
        "credential-host": { type: "string", multiple: true },
        "credential-auth": { type: "string" },
        "credential-delivery": { type: "string" },
        "credential-stdin": { type: "boolean" },
        bin: { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  const [subcommand, alias, ...extra] = positionals;
  if (extra.length > 0) throw new UsageError(`unexpected argument "${extra[0]}"`);
  const config = configFrom(io, values.config);
  const principals = [
    ...(values.user ?? []).map((name) => ({ kind: "user" as const, name })),
    ...(values.group ?? []).map((name) => ({ kind: "group" as const, name })),
  ];
  const print = (result: unknown) => io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  // What people read goes to stderr; stdout keeps the JSON scripts read.
  const p = paint(io.color === true);
  const say = (line: string) => io.stderr.write(`${line}\n`);
  switch (subcommand) {
    case "list":
      if (alias !== undefined) throw new UsageError(`unexpected argument "${alias}"`);
      {
        const listed = await admin(config, { method: "account.list" });
        printList(io, values.json, listed, {
          headers: ["alias", "provider", "owner", "status", "credential"],
          row: (a) => [a.alias, a.provider, a.owner, accountStatus(a), a.credentialDelivery ?? ""],
          empty: "No accounts yet. Connect one: heel connect <service> --as <name>",
          tint: statusTone,
        });
        if (values.json !== true) {
          for (const message of binaryMissing(listed)) say(warn(p, message));
        }
        return EXIT.ok;
      }
    case "set": {
      if (alias === undefined) throw new UsageError("missing account alias");
      if (values.bin !== undefined) {
        if (
          values["credential-host"] !== undefined ||
          values["credential-auth"] !== undefined ||
          values["credential-delivery"] !== undefined ||
          values["credential-stdin"] === true
        ) {
          throw new UsageError("give --bin on its own");
        }
        print(await admin(config, { method: "account.bin", params: { alias, bin: values.bin } }));
        say(done(p, `${alias} now runs ${values.bin}`));
        say(changedHeel(p, config));
        return EXIT.ok;
      }
      const credentialHosts = values["credential-host"] ?? [];
      const delivery = deliveryFlag(values["credential-delivery"]);
      if (
        credentialHosts.length === 0 &&
        delivery === null &&
        values["credential-auth"] === undefined &&
        values["credential-stdin"]
      ) {
        // Only a new key or token: every setting stays as it is.
        const value = await readCredential(io);
        print(
          await admin(config, {
            method: "account.credential",
            params: { alias, credential: { type: "static", value } },
          }),
        );
        say(done(p, `New key stored for ${alias}. Revoke the old one with the provider.`));
        say(changedHeel(p, config));
        return EXIT.ok;
      }
      if (credentialHosts.length === 0 && delivery !== "env") {
        // The CLI runs on heel's host; macOS refuses env delivery, so don't offer it there.
        let choices = "at least one --credential-host <host>, or --credential-delivery env";
        if (envDeliveryRefusedOn(process.platform))
          choices = "or at least one --credential-host <host>";
        throw new UsageError(`give --credential-stdin (a new key or token), ${choices}`);
      }
      let credential: { type: "static"; value: string } | undefined;
      if (values["credential-stdin"]) {
        const value = await readCredential(io);
        credential = { type: "static", value };
      }
      const configured = ConfiguredAccountResult.parse(
        await admin(config, {
          method: "account.configure",
          params: {
            alias,
            credentialHosts,
            credentialAuth: values["credential-auth"] ?? null,
            ...(delivery !== null && { credentialDelivery: delivery }),
            ...(credential !== undefined && { credential }),
          },
        }),
      );
      print(configured);
      say(done(p, `Updated ${alias}`));
      say(changedHeel(p, config));
      if (configured.rotate) {
        say(
          warn(
            p,
            `The program could read this key until now. Rotate it, then: heel account set ${alias} --credential-host ... --credential-stdin`,
          ),
        );
      }
      if (configured.credentialDelivery === "env") {
        say(
          warn(
            p,
            "The program now reads the key from its environment, and so can anything it runs.",
          ),
        );
      }
      return EXIT.ok;
    }
    case "remove": {
      if (alias === undefined) throw new UsageError("missing account alias");
      const removed = await admin(config, { method: "account.remove", params: { alias } });
      print(removed);
      say(done(p, `Removed ${alias} and its key. Revoke the key with the provider too.`));
      say(changedHeel(p, config));
      return EXIT.ok;
    }
    case "share":
    case "unshare": {
      if (alias === undefined) throw new UsageError("missing account alias");
      const [principal, ...more] = principals;
      if (principal === undefined || more.length > 0) {
        throw new UsageError("give exactly one --user <name> or --group <group>");
      }
      print(
        await admin(config, {
          method: SHARE_METHOD[subcommand],
          params: { alias, ...principal },
        }),
      );
      say(done(p, `${SHARE_DONE[subcommand]} ${alias} with ${principal.kind} ${principal.name}`));
      say(changedHeel(p, config));
      return EXIT.ok;
    }
    case "approvers":
      if (alias === undefined) throw new UsageError("missing account alias");
      print(
        await admin(config, {
          method: "account.approvers",
          params: { alias, repo: values.repo ?? null, approvers: principals },
        }),
      );
      say(done(p, `Set who approves ${alias}`));
      say(changedHeel(p, config));
      return EXIT.ok;
    case "sharing":
      if (alias === undefined) throw new UsageError("missing account alias");
      print(await admin(config, { method: "account.sharing", params: { alias } }));
      return EXIT.ok;
    default:
      if (subcommand === undefined) throw new UsageError("missing account subcommand");
      throw new UsageError(`unknown account subcommand "${subcommand}"`);
  }
}
