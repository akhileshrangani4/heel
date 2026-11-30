import { parseArgs } from "node:util";
import { z } from "zod";
import { envDeliveryRefusedOn } from "../../definitions/credential-delivery.ts";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  deliveryFlag,
  EXIT,
  JSON_OPTION,
  parseOrUsage,
  printList,
  readCredential,
  UsageError,
} from "../common.ts";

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
  switch (subcommand) {
    case "list":
      if (alias !== undefined) throw new UsageError(`unexpected argument "${alias}"`);
      {
        const listed = await admin(config, { method: "account.list" });
        printList(io, values.json, listed, {
          headers: ["alias", "provider", "owner", "status", "credential"],
          row: (a) => [a.alias, a.provider, a.owner, accountStatus(a), a.credentialDelivery ?? ""],
          empty: "No accounts yet. Connect one: heel connect <provider> --as <alias>",
        });
        if (values.json !== true) {
          for (const message of binaryMissing(listed)) io.stderr.write(`${message}\n`);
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
        io.stderr.write(`"${alias}" now runs ${values.bin}.\n`);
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
        io.stderr.write(
          `Stored the new credential for "${alias}". Revoke the old one with the provider.\n`,
        );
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
      if (configured.rotate) {
        io.stderr.write(
          `Until now the program held this credential in its environment, where anything it ran could copy it. ` +
            `Rotate it with the provider, then give heel the new one: ` +
            `heel account set ${alias} --credential-host ... --credential-stdin\n`,
        );
      }
      if (configured.credentialDelivery === "env") {
        io.stderr.write(
          `The program now gets the credential itself, in its environment, where anything it runs can read it. ` +
            `heel warns about this account at every start.\n`,
        );
      }
      return EXIT.ok;
    }
    case "remove": {
      if (alias === undefined) throw new UsageError("missing account alias");
      const removed = await admin(config, { method: "account.remove", params: { alias } });
      print(removed);
      io.stderr.write(
        `Removed "${alias}" and its stored credential. Agents can no longer use it; ` +
          "revoke the credential with the provider too.\n",
      );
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
