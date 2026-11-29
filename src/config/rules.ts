import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { z } from "zod";
import {
  type CompiledRulesFile,
  compileRulesFile,
  type Layer,
  type RuleIssue,
} from "../core/rules/compile.ts";
import type { RuleSet } from "../core/rules/evaluate.ts";
import { HideEntry, Rule, RulesFile } from "../core/rules/schema.ts";
import { hasErrnoCode } from "../util/errno.ts";
import type { Failure } from "../util/result.ts";
import {
  type InvalidYaml,
  invalidYaml,
  issueAt,
  type ParsedYaml,
  parseYamlDocument,
  validateYaml,
  type YamlIssue,
} from "./yaml.ts";

/**
 * Finds, parses, validates and compiles the rules files: `$HEEL_HOME/org-rules.yaml` and one
 * `$HEEL_HOME/rules/<user>.yaml` per user. Either may be absent: no org file
 * means no org rules, and a user without a file has no rules of their own,
 * so their agents' calls fall through to the default deny.
 */

export const ORG_RULES_FILE = "org-rules.yaml";
export const OWNER_RULES_DIR = "rules";
const OWNER_SUFFIX = ".yaml";

export interface RulesPaths {
  /** `$HEEL_HOME`; rule refs name files relative to it. */
  home: string;
  orgFile: string;
  ownersDir: string;
}

export function rulesPaths(home: string): RulesPaths {
  return { home, orgFile: join(home, ORG_RULES_FILE), ownersDir: join(home, OWNER_RULES_DIR) };
}

/** One file that loaded, for `heel rules check` to summarize. */
export interface LoadedFileSummary {
  /** Relative to `$HEEL_HOME`, e.g. `rules/alice.yaml`. */
  file: string;
  layer: Layer;
  /** The user whose agents these rules govern; absent for the org file. */
  user?: string;
  rules: number;
  hide: number;
}

export interface LoadedRules {
  set: RuleSet;
  files: readonly LoadedFileSummary[];
  /** Problems that don't stop the set loading, e.g. a run limit with no hourly limit below it. */
  warnings: readonly YamlIssue[];
}

/** Every rules file, loaded as far as each one allows. */
export interface RulesLoad extends LoadedRules {
  /** Every problem in every file, each with its path, line and column. */
  errors: readonly YamlIssue[];
  /** Which files the errors are in, so a reload can hold back only those. */
  failed: {
    org: boolean;
    /** `rules/` itself couldn't be read, so no owner file can be trusted. */
    ownersDir: boolean;
    /** Owners whose file has an error; they are missing from `set.owners`. */
    owners: ReadonlySet<string>;
  };
}

/**
 * Loads every rules file into one set. Every file is read and checked before
 * anything is returned, so a caller swapping sets never sees half of an
 * edit. A problem in any file fails the whole load, listing every problem in
 * every file, each with its path, line and column.
 */
export function loadRuleSet(paths: RulesPaths): ({ ok: true } & LoadedRules) | InvalidYaml {
  const { errors, failed: _failed, ...loaded } = loadRuleFiles(paths);
  if (errors.length > 0) return invalidYaml(errors);
  return { ok: true, ...loaded };
}

/**
 * Loads each rules file on its own: a file with an error is left out and
 * named in `failed`, and the rest still load. Hot reload uses this so one
 * person's broken file holds back only their own edits.
 */
export function loadRuleFiles(paths: RulesPaths): RulesLoad {
  const errors: YamlIssue[] = [];
  const warnings: YamlIssue[] = [];
  const files: LoadedFileSummary[] = [];

  const load = (path: string, layer: Layer, user?: string): CompiledRulesFile | null => {
    const read = readRulesFile(path);
    if (!read.ok) {
      errors.push(read.issue);
      return null;
    }
    if (read.text === null) return null;
    const display = displayName(paths.home, path);
    const compiled = compileRulesText(read.text, path, display, layer);
    if (!compiled.ok) {
      errors.push(...compiled.issues);
      return null;
    }
    warnings.push(...compiled.warnings);
    files.push({
      file: display,
      layer,
      ...(user !== undefined && { user }),
      rules: compiled.file.rules.length,
      hide: compiled.file.hide.length,
    });
    return compiled.file;
  };

  let mark = errors.length;
  const org = load(paths.orgFile, "org");
  const orgFailed = errors.length > mark;

  mark = errors.length;
  const entries = ownerEntries(paths.ownersDir, errors);
  const dirFailed = errors.length > mark;

  const owners = new Map<string, CompiledRulesFile>();
  const failedOwners = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "misnamed") {
      warnings.push(fileIssue(entry.path, `ignored: rules files end in ${OWNER_SUFFIX}`));
      continue;
    }
    mark = errors.length;
    const compiled = load(entry.path, "owner", entry.user);
    if (compiled !== null) owners.set(entry.user, compiled);
    else if (errors.length > mark) failedOwners.add(entry.user);
  }

  return {
    set: { org, owners },
    files,
    warnings,
    errors,
    failed: { org: orgFailed, ownersDir: dirFailed, owners: failedOwners },
  };
}

/**
 * Parses, validates and compiles one rules file's text. `path` locates
 * problems for the person fixing them; `display` (relative to `$HEEL_HOME`)
 * is the name rule refs carry into audit and onto the approval page, so
 * heel's install path never reaches an agent.
 */
export function compileRulesText(
  source: string,
  path: string,
  display: string,
  layer: Layer,
): { ok: true; file: CompiledRulesFile; warnings: YamlIssue[] } | InvalidYaml {
  const parsed = parseYamlDocument(source, path);
  if (!parsed.ok) return parsed;
  const input = validateYaml(parsed, RulesFile);
  if (!input.ok) {
    return invalidYaml(
      byPosition([...input.issues, ...compileIssuesOfValidEntries(parsed, display, layer)]),
    );
  }
  const result = compileRulesFile(input.data, {
    file: display,
    layer,
    lineOf: (issuePath) => parsed.locate(issuePath).line,
  });
  if (!result.ok) return invalidYaml(result.errors.map((issue) => located(parsed, issue)));
  const warnings = result.warnings.map((issue) => located(parsed, issue));
  return { ok: true, file: result.file, warnings };
}

/**
 * When a file's shape is wrong, the compiler can't run on the whole file, so
 * its problems (unknown match keys, duplicate names, ...) would only show up
 * after the shape is fixed. Compiling the entries that are shaped right
 * reports both kinds of problem in one `heel rules check`.
 */
function compileIssuesOfValidEntries(
  parsed: ParsedYaml,
  display: string,
  layer: Layer,
): YamlIssue[] {
  const value = parsed.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  const rules = shapedEntries(record["rules"], Rule);
  const hide = shapedEntries(record["hide"], HideEntry);
  // Paths from the compiler index the filtered lists; map them back to the file's.
  const indicesOf = (key: PropertyKey | undefined): number[] | null => {
    if (key === "rules") return rules.indices;
    if (key === "hide") return hide.indices;
    return null;
  };
  const original = (path: readonly PropertyKey[]): PropertyKey[] => {
    const [key, index, ...rest] = path;
    const indices = indicesOf(key);
    if (key === undefined || indices === null || typeof index !== "number") return [...path];
    return [key, indices[index] ?? index, ...rest];
  };
  const result = compileRulesFile(
    { rules: rules.entries, hide: hide.entries },
    { file: display, layer, lineOf: (issuePath) => parsed.locate(original(issuePath)).line },
  );
  if (result.ok) return [];
  return result.errors.map((issue) => issueAt(parsed, original(issue.path), issue.message));
}

function shapedEntries<S extends z.ZodType>(
  list: unknown,
  schema: S,
): { entries: z.output<S>[]; indices: number[] } {
  const entries: z.output<S>[] = [];
  const indices: number[] = [];
  if (!Array.isArray(list)) return { entries, indices };
  list.forEach((entry, i) => {
    const result = schema.safeParse(entry);
    if (result.success) {
      entries.push(result.data);
      indices.push(i);
    }
  });
  return { entries, indices };
}

function byPosition(issues: YamlIssue[]): YamlIssue[] {
  return issues.sort((a, b) => a.line - b.line || a.col - b.col);
}

function located(parsed: ParsedYaml, issue: RuleIssue): YamlIssue {
  return issueAt(parsed, issue.path, issue.message);
}

type OwnerEntry = { kind: "file"; path: string; user: string } | { kind: "misnamed"; path: string };

/**
 * The owner files, sorted by name so loads and messages are deterministic.
 * Hidden files and editor leftovers (`alice.yaml~`, `.alice.yaml.swp`) are
 * skipped silently. A `.yml` file is reported: its author meant it to count,
 * and heel would otherwise ignore it without a word.
 */
function ownerEntries(dir: string, errors: YamlIssue[]): OwnerEntry[] {
  let dirents: Dirent[];
  try {
    dirents = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (hasErrnoCode(error, "ENOENT")) return [];
    errors.push(fileIssue(dir, readMessage(error)));
    return [];
  }
  const entries: OwnerEntry[] = [];
  for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
    const name = dirent.name;
    if (name.startsWith(".") || !(dirent.isFile() || dirent.isSymbolicLink())) continue;
    const path = join(dir, name);
    if (name.endsWith(".yml")) entries.push({ kind: "misnamed", path });
    else if (name.endsWith(OWNER_SUFFIX)) {
      entries.push({ kind: "file", path, user: name.slice(0, -OWNER_SUFFIX.length) });
    }
  }
  return entries;
}

/** The file's text, or null when it doesn't exist. Any other read failure is a load error. */
function readRulesFile(
  path: string,
): { ok: true; text: string | null } | (Failure<"unreadable"> & { issue: YamlIssue }) {
  try {
    return { ok: true, text: readFileSync(path, "utf8") };
  } catch (error) {
    if (hasErrnoCode(error, "ENOENT")) return { ok: true, text: null };
    const issue = fileIssue(path, readMessage(error));
    return { ok: false, code: "unreadable", message: issue.message, issue };
  }
}

function readMessage(error: unknown): string {
  if (error instanceof Error && "code" in error) return `can't be read (${String(error.code)})`;
  return `can't be read (${String(error)})`;
}

function fileIssue(file: string, message: string): YamlIssue {
  return { file, line: 1, col: 1, path: "", message };
}

/** A path relative to `$HEEL_HOME` with `/` separators, e.g. `rules/alice.yaml`. */
function displayName(home: string, path: string): string {
  return relative(home, path).split(sep).join("/");
}
