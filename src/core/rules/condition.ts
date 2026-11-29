import { RE2JS, RE2JSException } from "re2js";
import { normalizeAddress, parseDomainPattern } from "./address.ts";
import type { FieldRef } from "./facts.ts";
import type { Check, Condition, Scalar } from "./match.ts";
import { type MatchInput, NAMED_KEY_PATTERN, PATH_KEY_PATTERN } from "./schema.ts";

/**
 * Compiles one condition of a rule or a hide entry: its values normalized the
 * way heel normalizes a call's, and its operators turned into the checks the
 * evaluator runs. Also which field a dotted match key reads. Pure.
 */

export type IssuePath = readonly (string | number)[];

export type Report = (path: IssuePath, message: string) => void;

/**
 * What every operator object can hold once Zod has checked it for its field.
 * Zod types optional keys as `?: T | undefined`, hence the explicit undefined.
 */
interface OperatorInput {
  equals?: Scalar | readonly Scalar[] | undefined;
  one_of?: readonly Scalar[] | undefined;
  any_of?: readonly Scalar[] | undefined;
  matches?: string | undefined;
  any_domain_in?: readonly string[] | undefined;
  all_domain_in?: readonly string[] | undefined;
  max?: number | undefined;
  all_in_thread?: true | undefined;
}
export type ConditionInput = Scalar | OperatorInput;

const PATH_KEY = new RegExp(PATH_KEY_PATTERN);
const NAMED_KEY = new RegExp(NAMED_KEY_PATTERN);

export function dottedField(key: string): FieldRef | null {
  if (PATH_KEY.test(key)) {
    const [root, ...path] = key.split(".");
    if (root === "body") return { kind: "path", root: "body", path };
    return { kind: "path", root: "args", path };
  }
  if (NAMED_KEY.test(key)) {
    const dot = key.indexOf(".");
    const name = key.slice(dot + 1);
    if (key.slice(0, dot) === "flags") return { kind: "named", root: "flags", key: name };
    return { kind: "named", root: "query", key: name };
  }
  return null;
}

/** Fields whose call values heel normalizes; literal rule values get the same treatment. */
const CASED_FIELDS: Readonly<Record<string, (value: string) => string>> = {
  repo: (value) => value.toLowerCase(),
  method: (value) => value.toUpperCase(),
};

/**
 * Fields whose call values heel stores in one case (repo, addresses and
 * currency lower, method and team upper, Linear and Notion ids lower-case
 * hex). A `matches` pattern on them ignores case: `team: { matches: "eng" }`
 * means ENG. Changing the pattern's own letters instead would change escapes
 * such as \D into \d.
 */
const ONE_CASE_FIELDS: ReadonlySet<string> = new Set([
  "repo",
  "method",
  "team",
  "currency",
  "project",
  "parent",
  "recipients",
]);

export function compileCondition<F>(
  key: string,
  raw: ConditionInput,
  field: F,
  addresses: boolean,
  at: IssuePath,
  report: Report,
): { condition: Condition<F>; allInThread: boolean } {
  const ops = operators(raw);
  const checks: Check[] = [];
  const cased = CASED_FIELDS[key];
  // A query parameter or a CLI flag's value is always text on the call, so a
  // number in the rule means its text: `query.limit: 100` matches `?limit=100`.
  // (A bare flag is `true`, which stays a boolean; a JSON body keeps its numbers.)
  const textual = key.startsWith("query.") || key.startsWith("flags.");
  const operand = (value: Scalar, path: IssuePath): Scalar => {
    if (textual && typeof value === "number") return String(value);
    // A call's repo is lower case and its method upper case; a rule written
    // `repo: Acme/Web` or `method: get` means the same and must match it.
    if (cased !== undefined && typeof value === "string") return cased(value);
    if (!addresses) return value;
    if (typeof value === "string") {
      const address = normalizeAddress(value);
      if (address !== null) return address;
    }
    report(path, `not an email address: ${JSON.stringify(value)}`);
    return String(value);
  };

  if (ops.equals !== undefined) {
    const value = ops.equals;
    if (isScalarList(value)) {
      checks.push({ op: "equals", value: value.map((v, j) => operand(v, [...at, "equals", j])) });
    } else {
      checks.push({ op: "equals", value: operand(value, [...at, "equals"]) });
    }
  }
  for (const op of ["one_of", "any_of"] as const) {
    const values = ops[op];
    if (values === undefined) continue;
    checks.push({ op, values: new Set(values.map((v, j) => operand(v, [...at, op, j]))) });
  }
  if (ops.matches !== undefined) {
    const regex = compileRegex(
      ops.matches,
      [...at, "matches"],
      report,
      ONE_CASE_FIELDS.has(key) || addresses,
    );
    if (regex !== null) checks.push({ op: "matches", source: ops.matches, regex });
  }
  for (const op of ["any_domain_in", "all_domain_in"] as const) {
    const values = ops[op];
    if (values === undefined) continue;
    const domains = values.flatMap((text, j) => {
      const pattern = parseDomainPattern(text);
      if (pattern === null) {
        report([...at, op, j], `not a domain: ${JSON.stringify(text)}`);
        return [];
      }
      return [pattern];
    });
    checks.push({ op, domains });
  }
  if (ops.max !== undefined) checks.push({ op: "max", n: ops.max });

  const allInThread = ops.all_in_thread === true;
  // Count what was written, not what compiled, so a bad operand reports once.
  const written = Object.values(ops).some((value) => value !== undefined);
  if (!written) report(at, `${key} needs at least one operator`);
  return { condition: { key, field, addresses, checks }, allInThread };
}

/** A bare value is shorthand for `equals`. */
function operators(raw: ConditionInput): OperatorInput {
  if (isOperatorInput(raw)) return raw;
  return { equals: raw };
}

function isOperatorInput(raw: ConditionInput): raw is OperatorInput {
  return typeof raw === "object" && raw !== null;
}

function isScalarList(value: Scalar | readonly Scalar[]): value is readonly Scalar[] {
  return Array.isArray(value);
}

/**
 * Patterns use RE2 syntax and match the whole value (anchored), so a rule
 * can't hang heel on a crafted input and `prod` never matches `nonprod`.
 */
function compileRegex(
  source: string,
  at: IssuePath,
  report: Report,
  caseInsensitive = false,
): RE2JS | null {
  try {
    if (caseInsensitive) return RE2JS.compile(source, RE2JS.CASE_INSENSITIVE);
    return RE2JS.compile(source, 0);
  } catch (error) {
    if (!(error instanceof RE2JSException)) throw error;
    report(at, `invalid RE2 pattern: ${error.message}`);
    return null;
  }
}

type TextInput = MatchInput["action"];

/** The values a text condition names literally (shorthand, equals, one_of, any_of). */
export function literalStrings(condition: TextInput): ReadonlySet<string> {
  if (condition === undefined) return new Set();
  if (typeof condition === "string") return new Set([condition]);
  const values = new Set<string>();
  if (condition.equals !== undefined) values.add(condition.equals);
  for (const value of condition.one_of ?? []) values.add(value);
  for (const value of condition.any_of ?? []) values.add(value);
  return values;
}
