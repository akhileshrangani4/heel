import { parseArgs } from "node:util";
import { z } from "zod";
import { AUDIT_EXPORT_MAX_PAGE } from "../../admin/protocol.ts";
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

const AuditExportPageResult = z.object({
  lines: z.array(z.string()),
  throughId: z.int(),
  nextAfterId: z.int(),
  done: z.boolean(),
});

const DURATION_UNITS_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/**
 * Pure: an `--since`/`--until` value as an ISO 8601 instant. Accepts a full
 * timestamp with offset, a date (midnight UTC), or a duration before `now`
 * (`90m`, `24h`, `7d`). Null when the text is none of these.
 */
export function parseExportTime(text: string, now: Date): string | null {
  const duration = /^(\d{1,6})([mhd])$/.exec(text);
  if (duration) {
    const [, amount, unit] = duration;
    const ms = Number(amount) * DURATION_UNITS_MS[unit as keyof typeof DURATION_UNITS_MS];
    return new Date(now.getTime() - ms).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(`${text}T00:00:00Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text
      ? null
      : date.toISOString();
  }
  if (z.iso.datetime({ offset: true }).safeParse(text).success) {
    return new Date(text).toISOString();
  }
  return null;
}

/**
 * `heel audit export`. Pages through one pinned snapshot of the log and
 * streams each page to stdout, so memory stays bounded on a large log.
 */
export async function auditCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: {
        ...CONFIG_OPTION,
        since: { type: "string" },
        until: { type: "string" },
        format: { type: "string", default: "jsonl" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (onePositional(positionals, "audit subcommand") !== "export") {
    throw new UsageError(`unknown audit subcommand "${positionals[0]}"`);
  }
  if (values.format !== "jsonl") throw new UsageError(`unsupported --format "${values.format}"`);
  const now = new Date();
  const window: { since?: string; until?: string } = {};
  for (const flag of ["since", "until"] as const) {
    const text = values[flag];
    if (text === undefined) continue;
    const instant = parseExportTime(text, now);
    if (instant === null) throw new UsageError(`--${flag}: cannot read "${text}" as a time`);
    window[flag] = instant;
  }
  const config = configFrom(io, values.config);
  let afterId = 0;
  let throughId: number | undefined;
  for (;;) {
    const page = AuditExportPageResult.parse(
      await admin(config, {
        method: "audit.export",
        params: {
          ...window,
          afterId,
          limit: AUDIT_EXPORT_MAX_PAGE,
          ...(throughId === undefined ? {} : { throughId }),
        },
      }),
    );
    if (page.lines.length > 0) io.stdout.write(page.lines.join(""));
    if (page.done) return EXIT.ok;
    afterId = page.nextAfterId;
    throughId = page.throughId;
  }
}
