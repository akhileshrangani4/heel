import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { hasErrnoCode } from "../../util/errno.ts";
import { createMasterKeyFile } from "../../vault/key.ts";
import {
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  onePositional,
  parseOrUsage,
  RefusedError,
  UsageError,
} from "../common.ts";
import { done, paint, warn } from "../style.ts";

export function vaultCommand(args: string[], io: CliIo): number {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({ args, options: CONFIG_OPTION, allowPositionals: true, strict: true }),
  );
  if (onePositional(positionals, "vault subcommand") !== "init") {
    throw new UsageError(`unknown vault subcommand "${positionals[0]}"`);
  }
  const config = configFrom(io, values.config);
  const keyFile = config.vault.keyFile;
  mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
  try {
    createMasterKeyFile(keyFile);
  } catch (error) {
    if (hasErrnoCode(error, "EEXIST")) {
      throw new RefusedError(`${keyFile} already exists; heel never replaces a master key`);
    }
    throw error;
  }
  const p = paint(io.color === true);
  io.stdout.write(
    `${done(p, `Created the master key at ${keyFile}`)}\n` +
      `${warn(p, "Back it up: without it, stored credentials can't be decrypted.")}\n`,
  );
  return EXIT.ok;
}
