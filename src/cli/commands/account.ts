import { parseArgs } from "node:util";
import { z } from "zod";
import { OUTSIDE_SANDBOX } from "../../definitions/sandbox-choice.ts";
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
 * `heel account set <alias> --credential-host <host>...
 * [--credential-auth <auth>]`, and sharing:
 * `heel account share|unshare <alias> --user <name> | --group <group>`,
 * `heel account approvers <alias> [--repo <owner/name>] [--user <name>]... [--group <group>]...`
 * (no principals clears that scope), `heel account sharing <alias>`.
 */
const SHARE_METHOD = { share: "account.share", unshare: "account.unshare" } as const;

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
      return printList(io, values.json, await admin(config, { method: "account.list" }), {
        headers: ["alias", "provider", "owner", "status", "credential", "sandbox"],
        row: (a) => [
          a.alias,
          a.provider,
          a.owner,
          statusWord(a.status),
          a.credentialDelivery ?? "",
          sandboxWord(a.outsideSandbox),
        ],
        empty: "No accounts yet. Connect one: heel connect <provider> --as <alias>",
      });
    case "set": {
      if (alias === undefined) throw new UsageError("missing account alias");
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
        throw new UsageError(
          "give --credential-stdin (a new key or token), at least one --credential-host <host>, or --credential-delivery env",
        );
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

/** Pure: the sandbox column of `heel account list`; empty for an account that runs in it. */
export function sandboxWord(outside: boolean): string {
  if (outside) return OUTSIDE_SANDBOX;
  return "";
}
