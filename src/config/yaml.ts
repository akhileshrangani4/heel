import { type Document, isNode, LineCounter, parseDocument } from "yaml";
import type { z } from "zod";
import type { Failure } from "../util/result.ts";

/** One problem in a YAML file, located for the person who has to fix it. */
export interface YamlIssue {
  file: string;
  line: number;
  col: number;
  /** Dotted path to the offending value, empty for document-level problems. */
  path: string;
  message: string;
}

/** A YAML file that didn't parse or validate, with every issue located. */
export interface InvalidYaml extends Failure<"invalid_yaml"> {
  issues: readonly YamlIssue[];
}

/** The failure for these issues; its message lists them, one a line. */
export function invalidYaml(issues: readonly YamlIssue[]): InvalidYaml {
  return {
    ok: false,
    code: "invalid_yaml",
    message: issues.map(formatYamlIssue).join("\n"),
    issues,
  };
}

export function formatYamlIssue(issue: YamlIssue): string {
  const where = `${issue.file}:${issue.line}:${issue.col}`;
  if (issue.path) return `${where}: ${issue.path}: ${issue.message}`;
  return `${where}: ${issue.message}`;
}

/** A position in a source file, 1-based. */
export interface SourcePos {
  line: number;
  col: number;
}

/** A parsed YAML document that can still say where each value came from. */
export interface ParsedYaml {
  file: string;
  value: unknown;
  /** Where the value at `path` starts; a missing path points at its deepest existing parent. */
  locate(path: readonly PropertyKey[]): SourcePos;
}

/**
 * Parses YAML 1.2 (core schema, duplicate keys rejected). Syntax errors come
 * back as InvalidYaml, each with its file, line and column. An empty file is
 * an empty mapping.
 */
export function parseYamlDocument(
  source: string,
  file: string,
): ({ ok: true } & ParsedYaml) | InvalidYaml {
  const lineCounter = new LineCounter();
  const doc = parseDocument(source, {
    version: "1.2",
    schema: "core",
    uniqueKeys: true,
    prettyErrors: false,
    lineCounter,
  });

  const syntaxIssues: YamlIssue[] = [...doc.errors, ...doc.warnings].map((error) => {
    const pos = lineCounter.linePos(error.pos[0]);
    return { file, line: pos.line, col: pos.col, path: "", message: error.message };
  });
  if (syntaxIssues.length > 0) return invalidYaml(syntaxIssues);

  return {
    ok: true,
    file,
    value: plainValue(doc),
    locate: (path) => lineCounter.linePos(locateOffset(doc, path)),
  };
}

export function issueAt(
  parsed: ParsedYaml,
  path: readonly PropertyKey[],
  message: string,
): YamlIssue {
  const pos = parsed.locate(path);
  return {
    file: parsed.file,
    line: pos.line,
    col: pos.col,
    path: path.map(String).join("."),
    message,
  };
}

/** Validates a parsed document with a Zod schema; every issue is located. */
export function validateYaml<S extends z.ZodType>(
  parsed: ParsedYaml,
  schema: S,
): { ok: true; data: z.output<S> } | InvalidYaml {
  const result = schema.safeParse(parsed.value);
  if (result.success) return { ok: true, data: result.data };
  return invalidYaml(
    explainIssues(result.error.issues, []).map((issue) =>
      issueAt(parsed, issue.path, issue.message),
    ),
  );
}

/**
 * A union reports one vague "invalid input" when no branch accepts the value.
 * When exactly one branch accepted the value's type (an operator object
 * against `string | {operators}`), its own issues say what is actually wrong,
 * e.g. an empty list or a bad enum value, so report those instead.
 */
function explainIssues(
  issues: readonly z.core.$ZodIssue[],
  base: readonly PropertyKey[],
): { path: PropertyKey[]; message: string }[] {
  return issues.flatMap((issue) => {
    const path = [...base, ...issue.path];
    if (issue.code === "invalid_union") {
      const applicable = issue.errors.filter((branch) => !rejectsTypeOnly(branch));
      const [only] = applicable;
      if (applicable.length === 1 && only !== undefined) return explainIssues(only, path);
    }
    return [{ path, message: issue.message }];
  });
}

function rejectsTypeOnly(branch: readonly z.core.$ZodIssue[]): boolean {
  const [first] = branch;
  return branch.length === 1 && first?.code === "invalid_type" && first.path.length === 0;
}

/**
 * Parses and validates in one step; heel.yaml, the rules files and the
 * `heel rules test` case files share this.
 */
export function parseYamlStrict<S extends z.ZodType>(
  source: string,
  file: string,
  schema: S,
): { ok: true; data: z.output<S> } | InvalidYaml {
  const parsed = parseYamlDocument(source, file);
  if (!parsed.ok) return parsed;
  return validateYaml(parsed, schema);
}

/**
 * Finds the source offset for a schema path: the deepest node that exists on
 * that path. A missing key points at its parent mapping.
 */
function plainValue(doc: Document): unknown {
  if (doc.contents === null) return {};
  return doc.toJS({ maxAliasCount: 100 });
}

function locateOffset(doc: Document, path: readonly PropertyKey[]): number {
  for (let depth = path.length; depth >= 0; depth -= 1) {
    const node: unknown = doc.getIn(path.slice(0, depth), true);
    if (isNode(node) && node.range) return node.range[0];
  }
  return 0;
}
