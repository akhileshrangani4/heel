import { parseArgs } from "node:util";
import {
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  parseOrUsage,
  UsageError,
} from "../common.ts";

/** `heel tui`: the full-screen view (src/cli/tui.ts). Needs a terminal. */
export async function tuiCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({ args, options: CONFIG_OPTION, allowPositionals: true, strict: true }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    io.stderr.write("heel: heel tui needs a terminal. For plain text, run: heel status\n");
    return EXIT.usage;
  }
  const { runTui } = await import("../tui.ts");
  return runTui(configFrom(io, values.config));
}
