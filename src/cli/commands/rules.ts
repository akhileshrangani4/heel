import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { adminCall } from "../../admin/client.ts";
import { compileRulesText } from "../../config/rules.ts";
import { formatYamlIssue } from "../../config/yaml.ts";
import { runCase } from "../../core/rules/cases.ts";
import type { RuleSet } from "../../core/rules/evaluate.ts";
import type { HideGapAccount } from "../../core/rules/hide-gaps.ts";
import { renderRulesJsonSchema } from "../../core/rules/json-schema.ts";
import type { ListedTools } from "../../core/rules/tool-names.ts";
import { readCommand } from "../../definitions/cli/index.ts";
import { actionsFor, lineDiff, requestDraft } from "../../drafting/draft.ts";
import type { Failure } from "../../util/result.ts";
import { Secret } from "../../vault/secret.ts";
import { loadSecret } from "../../vault/secret-file.ts";
import {
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  onePositional,
  parseOrUsage,
  UsageError,
} from "../common.ts";
import {
  formatCaseResults,
  formatCheckReport,
  formatInvalid,
  loadOrReport,
  readCases,
} from "../rules-report.ts";
import { errorPrefix, type Paint, paint, warn } from "../style.ts";

/**
 * `heel rules check|test|schema`. They read the rules files from `$HEEL_HOME`
 * directly, so they work with heel stopped and never touch a provider or the
 * database.
 */
export async function rulesCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, user: { type: "string" }, cases: { type: "string" } },
      allowPositionals: true,
      strict: true,
    }),
  );
  const [subcommand, ...rest] = positionals;
  if (subcommand !== "test" && subcommand !== "draft" && values.user !== undefined) {
    throw new UsageError("--user applies only to `heel rules test` and `heel rules draft`");
  }
  if (subcommand !== "draft" && values.cases !== undefined) {
    throw new UsageError("--cases applies only to `heel rules draft`");
  }
  switch (subcommand) {
    case "schema":
      if (rest.length > 0) throw new UsageError(`unexpected argument "${rest[0]}"`);
      io.stdout.write(renderRulesJsonSchema());
      return EXIT.ok;
    case "check": {
      if (rest.length > 0) throw new UsageError(`unexpected argument "${rest[0]}"`);
      const config = configFrom(io, values.config);
      const loaded = loadOrReport(io, config.home);
      if (loaded === null) return EXIT.dataErr;
      // Accounts come from the running heel; with heel stopped, their names and hide gaps aren't checked.
      let accounts: HideGapAccount[] | null = null;
      // MCP tool names, as heel last listed them; a heel too old to say leaves them unchecked.
      let tools: ListedTools[] = [];
      try {
        const response = await adminCall(config.adminSocketPath, { method: "account.list" });
        if (response.ok) accounts = response.result;
      } catch {
        accounts = null;
      }
      try {
        const listed = await adminCall(config.adminSocketPath, { method: "account.tools" });
        if (listed.ok) tools = listed.result;
      } catch {
        tools = [];
      }
      io.stdout.write(formatCheckReport(loaded, accounts, paint(io.color === true), tools));
      return EXIT.ok;
    }
    case "test": {
      const casesPath = resolve(onePositional(rest, "cases file"));
      const loaded = loadOrReport(io, configFrom(io, values.config).home);
      if (loaded === null) return EXIT.dataErr;
      const defaultUser = pickDefaultUser(loaded.set, values.user);
      if (defaultUser.ok === false) {
        io.stderr.write(`${errorPrefix(paint(io.color === true))} ${defaultUser.message}\n`);
        return EXIT.dataErr;
      }
      const cases = readCases(io, casesPath);
      if (cases === null) return EXIT.dataErr;
      const results = cases.map((testCase) =>
        runCase(loaded.set, testCase, defaultUser.user, readCommand),
      );
      io.stdout.write(formatCaseResults(results, paint(io.color === true)));
      if (results.every((result) => result.outcome === "pass")) return EXIT.ok;
      return EXIT.failed;
    }
    case "draft":
      return draftCommand(io, rest.join(" "), values);
    default:
      if (subcommand === undefined) throw new UsageError("missing rules subcommand");
      throw new UsageError(`unknown rules subcommand "${subcommand}"`);
  }
}

type DefaultUser = { ok: true; user: string | null } | Failure<"no_rules_file">;

/**
 * Pure: whose rules a case runs against when it names no user. `--user`
 * wins; otherwise the only user with a rules file, so a single-user install
 * needs no flag. With several, each case must name its user.
 */
export function pickDefaultUser(set: RuleSet, flag: string | undefined): DefaultUser {
  if (flag !== undefined) {
    if (set.owners.has(flag)) return { ok: true, user: flag };
    return {
      ok: false,
      code: "no_rules_file",
      message: `no rules file for user "${flag}" (rules/${flag}.yaml)`,
    };
  }
  return { ok: true, user: onlyUser(set) };
}

/** The one user with a rules file; null when there are none or several. */
function onlyUser(set: RuleSet): string | null {
  const users = [...set.owners.keys()];
  if (users.length === 1) return users[0] ?? null;
  return null;
}

/** The drafting model's key: from the environment, else the file heel.yaml names; null without one. */
function draftingKey(env: CliIo["env"], apiKeyFile: string | null): Secret | null {
  const fromEnv = env[DRAFTING_API_KEY_ENV];
  if (fromEnv !== undefined && fromEnv !== "") return new Secret(fromEnv);
  if (apiKeyFile === null) return null;
  return loadSecret(env, DRAFTING_API_KEY_ENV, apiKeyFile);
}

function fileText(path: string): string {
  if (existsSync(path)) return readFileSync(path, "utf8");
  return "";
}

function emptyOr(text: string, display: string): string {
  if (text === "") return "an empty file";
  return display;
}

/** Pure: a line diff with added lines green and removed ones red. */
function paintDiff(diff: string, p: Paint): string {
  return diff
    .split("\n")
    .map((line) => {
      if (line.startsWith("+")) return p.green(line);
      if (line.startsWith("-")) return p.red(line);
      return line;
    })
    .join("\n");
}

/** The environment variable that carries the drafting API key; it beats `api_key_file`. */
export const DRAFTING_API_KEY_ENV = "HEEL_DRAFTING_API_KEY";

/**
 * `heel rules draft "<words>"`: asks
 * the configured model for a rules file, validates it, and prints it with a
 * diff against the person's current file and, with `--cases`, the cases'
 * results against it. It never writes a file (I-17).
 */
async function draftCommand(
  io: CliIo,
  description: string,
  values: { config?: string | undefined; user?: string | undefined; cases?: string | undefined },
): Promise<number> {
  if (description.trim() === "")
    throw new UsageError('describe the rule: heel rules draft "<words>"');
  const config = configFrom(io, values.config);
  const p = paint(io.color === true);
  const heel = errorPrefix(p);
  if (config.drafting === null) {
    io.stderr.write(`${heel} drafting is off; add a drafting: section to heel.yaml\n`);
    return EXIT.config;
  }
  const loaded = loadOrReport(io, config.home);
  if (loaded === null) return EXIT.dataErr;
  const user = values.user ?? onlyUser(loaded.set);
  if (user === null) {
    io.stderr.write(`${heel} name whose rules to draft with --user <user>\n`);
    return EXIT.usage;
  }
  const env = io.env;
  const apiKey = draftingKey(env, config.drafting.apiKeyFile);

  // The person's accounts, from heel if it is running; their names and providers only.
  let accounts: { alias: string; provider: string }[] = [];
  try {
    const response = await adminCall(config.adminSocketPath, { method: "account.list" });
    if (response.ok) {
      accounts = response.result
        .filter((a) => a.owner === user)
        .map((a) => ({ alias: a.alias, provider: a.provider }));
    }
  } catch {
    io.stderr.write(`${warn(p, "heel isn't running, so the draft won't know your accounts")}\n`);
  }

  const drafted = await requestDraft(
    { baseUrl: config.drafting.baseUrl, model: config.drafting.model, apiKey },
    {
      description,
      schema: renderRulesJsonSchema(),
      accounts,
      actions: actionsFor(accounts.map((a) => a.provider)),
    },
    io.fetch ?? fetch,
    AbortSignal.timeout(120_000),
  );
  if (!drafted.ok) {
    io.stderr.write(`${heel} ${drafted.message}\n`);
    return EXIT.unavailable;
  }
  const { draft } = drafted;

  const display = `rules/${user}.yaml`;
  io.stdout.write(`Draft for ${display}:\n\n${draft}\n`);
  const compiled = compileRulesText(draft, `${display} (draft)`, display, "owner");
  if (!compiled.ok) {
    io.stderr.write(formatInvalid("the draft isn't a valid rules file", compiled.issues, p));
    return EXIT.dataErr;
  }
  for (const warning of compiled.warnings) {
    io.stdout.write(`${warn(p, formatYamlIssue(warning))}\n`);
  }
  const path = join(config.home, display);
  const current = fileText(path);
  io.stdout.write(
    `\nChanges from ${emptyOr(current, display)}:\n${paintDiff(lineDiff(current, draft), p)}`,
  );

  let passed = true;
  if (values.cases !== undefined) {
    const cases = readCases(io, resolve(values.cases));
    if (cases === null) return EXIT.dataErr;
    const owners = new Map(loaded.set.owners);
    owners.set(user, compiled.file);
    const results = cases.map((testCase) =>
      runCase({ ...loaded.set, owners }, testCase, user, readCommand),
    );
    io.stdout.write(`\nCases against the draft:\n${formatCaseResults(results, p)}`);
    passed = results.every((result) => result.outcome === "pass");
  }
  io.stdout.write(`\n${p.amber("Not saved.")} If it's right, save it as ${display}.\n`);
  if (passed) return EXIT.ok;
  return EXIT.failed;
}
