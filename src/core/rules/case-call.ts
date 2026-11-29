import { z } from "zod";
import type { Failure } from "../../util/result.ts";
import type { CliFields, HttpFields } from "../call.ts";
import { PROVIDER_FIELDS } from "../call.ts";
import type { RuleFacts } from "./facts.ts";

/**
 * The call a `heel rules test` case describes, and the facts the evaluator
 * reads from it: given field by field, or read from `argv` the way `heel run`
 * reads a command. Pure.
 */

export const count = z.int().nonnegative();

const CaseCallFields = z.strictObject({
  agent: z.string().min(1),
  account: z.string().min(1),
  provider: z.string().min(1).optional(),
  tool: z.string().min(1).optional(),
  action: z.string().min(1).optional(),
  kind: z.enum(["read", "write"]).optional(),
  recipients: z.array(z.string()).optional(),
  repo: z.string().min(1).optional(),
  calendar: z.string().min(1).optional(),
  fields: z
    .partialRecord(z.enum(PROVIDER_FIELDS), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
  items: count.default(1),
  run: z.string().min(1).optional(),
  args: z.unknown().optional(),
  persistence: z.boolean().optional(),
  http: z
    .strictObject({
      method: z.string().min(1),
      path: z.string().min(1),
      path_template: z.string().min(1).optional(),
      query: z.record(z.string(), z.union([z.string(), z.array(z.string())])).default({}),
      body: z.unknown().optional(),
    })
    .optional(),
  cli: z
    .strictObject({
      command: z.string().min(1),
      verb: z.string().min(1).optional(),
      subcommand: z.string().min(1).optional(),
      flags: z
        .record(z.string(), z.union([z.string(), z.literal(true), z.array(z.string())]))
        .default({}),
      argv: z.array(z.string()),
    })
    .optional(),
  /**
   * The command as `heel run` gets it. heel derives `cli`, `tool`, `action`,
   * `kind`, `repo` and `persistence` from it the way `heel run` does, so the
   * case can't describe a command heel would read differently.
   */
  argv: z.array(z.string()).min(1).optional(),
});

/** What `argv` derives; giving one of them as well would contradict heel's own reading. */
const DERIVED_FROM_ARGV = ["cli", "tool", "action", "kind", "repo", "persistence"] as const;

export const CaseCall = CaseCallFields.superRefine((call, ctx) => {
  if (call.argv === undefined) return;
  for (const key of DERIVED_FROM_ARGV) {
    if (call[key] !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: `heel derives ${key} from argv; remove one of them`,
      });
    }
  }
});
type CaseCallInput = z.output<typeof CaseCall>;

/** What heel reads from a command line, or why `heel run` would refuse it. */
export type CommandReading =
  | {
      ok: true;
      cli: CliFields;
      action?: string;
      kind?: "read" | "write";
      repo?: string;
      persistence?: true;
    }
  | Failure<"refused">;

/** Reads a command line as `heel run` does; supplied by the caller, since parsers live with the definitions. */
export type ReadCommand = (argv: readonly [string, ...string[]]) => CommandReading;

/** The case's call asks for something its own input doesn't supply. */
type CallInputFailure = Failure<"argv_empty" | "no_command_parsers" | "command_refused">;

export function caseFacts(
  call: CaseCallInput,
  readCommand?: ReadCommand,
): { ok: true; facts: RuleFacts } | CallInputFailure {
  const facts = givenFacts(call);
  if (call.argv !== undefined) {
    const command = commandFacts(call.argv, readCommand);
    if (!command.ok) return command;
    return { ok: true, facts: { ...facts, ...command.facts } };
  }
  // An HTTP call's tool is its method and path, the OpenAPI template when one matched.
  if (call.http !== undefined && facts.tool === undefined && facts.http !== undefined) {
    const tool = `${facts.http.method} ${facts.http.pathTemplate ?? facts.http.path}`;
    return { ok: true, facts: { ...facts, tool } };
  }
  return { ok: true, facts };
}

function commandFacts(
  argv: readonly string[],
  readCommand?: ReadCommand,
): { ok: true; facts: Partial<RuleFacts> } | CallInputFailure {
  const [command, ...rest] = argv;
  if (command === undefined) return { ok: false, code: "argv_empty", message: "argv is empty" };
  if (readCommand === undefined) {
    return {
      ok: false,
      code: "no_command_parsers",
      message: "argv cases need heel's command parsers",
    };
  }
  const read = readCommand([command, ...rest]);
  if (!read.ok) {
    return {
      ok: false,
      code: "command_refused",
      message: `heel run refuses this command: ${read.message}`,
    };
  }
  const { cli } = read;
  return {
    ok: true,
    facts: {
      cli,
      tool: [cli.command, cli.verb, cli.subcommand].filter((p) => p !== undefined).join(" "),
      ...(read.action !== undefined && { action: read.action }),
      ...(read.kind !== undefined && { kind: read.kind }),
      ...(read.repo !== undefined && { repo: read.repo }),
      ...(read.persistence !== undefined && { persistence: true }),
    },
  };
}

function givenFacts(call: CaseCallInput): RuleFacts {
  return {
    agent: call.agent,
    account: call.account,
    items: call.items,
    ...(call.provider !== undefined && { provider: call.provider }),
    ...(call.tool !== undefined && { tool: call.tool }),
    ...(call.action !== undefined && { action: call.action }),
    ...(call.kind !== undefined && { kind: call.kind }),
    ...(call.recipients !== undefined && { recipients: call.recipients }),
    // Normalized as heel normalizes a real call: lower-case repo, upper-case method.
    ...(call.repo !== undefined && { repo: call.repo.toLowerCase() }),
    ...(call.calendar !== undefined && { calendar: call.calendar }),
    ...(call.fields !== undefined && { fields: call.fields }),
    ...(call.run !== undefined && { runId: call.run }),
    ...(call.args !== undefined && { args: call.args }),
    ...(call.persistence !== undefined && { persistence: call.persistence }),
    ...(call.http !== undefined && { http: httpFacts(call.http) }),
    ...(call.cli !== undefined && { cli: cliFacts(call.cli) }),
  };
}

function httpFacts(http: NonNullable<CaseCallInput["http"]>): HttpFields {
  return {
    method: http.method.toUpperCase(),
    path: http.path,
    query: http.query,
    ...(http.path_template !== undefined && { pathTemplate: http.path_template }),
    ...(http.body !== undefined && { body: http.body }),
  };
}

function cliFacts(cli: NonNullable<CaseCallInput["cli"]>): CliFields {
  return {
    command: cli.command,
    flags: cli.flags,
    argv: cli.argv,
    ...(cli.verb !== undefined && { verb: cli.verb }),
    ...(cli.subcommand !== undefined && { subcommand: cli.subcommand }),
  };
}
