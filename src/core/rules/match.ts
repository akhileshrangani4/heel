import type { RE2JS } from "re2js";
import {
  type DomainPattern,
  domainMatches,
  domainOf,
  normalizeAddress,
  parseAddressList,
} from "./address.ts";
import { type FieldValue, MISSING } from "./facts.ts";

/**
 * The operators, compiled once at
 * load and applied to one field value per call. Pure.
 *
 * | Check         | single value               | list                        | empty list |
 * | equals        | exact                      | the set equals the set      | only []    |
 * | one_of        | in the set                 | every element in the set    | false      |
 * | any_of        | in the set                 | some element in the set     | false      |
 * | matches       | anchored RE2 match         | every element matches       | false      |
 * | any_domain_in | the address's domain       | some element's domain       | false      |
 * | all_domain_in | same as any_domain_in      | every element's domain      | false      |
 * | max           | number ≤ n                 | length ≤ n                  | true       |
 *
 * An absent field fails every check (I-18). "All" checks are false on an
 * empty list, so recipients that were never resolved can't pass vacuously.
 */

export type Scalar = string | number | boolean;

export type Check =
  /** A list operand compares as a set. */
  | { op: "equals"; value: Scalar | readonly Scalar[] }
  | { op: "one_of" | "any_of"; values: ReadonlySet<Scalar> }
  | { op: "matches"; source: string; regex: RE2JS }
  | { op: "any_domain_in" | "all_domain_in"; domains: readonly DomainPattern[] }
  | { op: "max"; n: number };

export interface Condition<F> {
  /** The key as written in the file, for messages. */
  key: string;
  field: F;
  /** The field holds email addresses: values are normalized before any check. */
  addresses: boolean;
  /**
   * ANDed. Empty when the key only carries a state check (`recipients:
   * { all_in_thread: true }`): the field must still be present.
   */
  checks: readonly Check[];
}

/**
 * `unparseable`: a value the check needs to read as an address isn't one.
 * `unreadable`: the field's value exists but heel can't read it (an HTTP body
 * in a content type it doesn't parse). Either way the rule can't be decided,
 * so the evaluator denies.
 */
export type Outcome = boolean | "unparseable" | "unreadable";

/** ANDs outcomes: any false is false; otherwise unparseable, then unreadable, wins. */
export function allOf(outcomes: Iterable<Outcome>): Outcome {
  let unparseable = false;
  let unreadable = false;
  for (const outcome of outcomes) {
    if (outcome === false) return false;
    if (outcome === "unparseable") unparseable = true;
    if (outcome === "unreadable") unreadable = true;
  }
  if (unparseable) return "unparseable";
  if (unreadable) return "unreadable";
  return true;
}

export function evalCondition<F>(condition: Condition<F>, raw: FieldValue): Outcome {
  if (raw.kind === "absent") return false;
  if (raw.kind === "unreadable") return "unreadable";
  if (!condition.addresses) return allOf(condition.checks.map((check) => evalCheck(check, raw)));
  const value = normalizeAddresses(raw);
  if (value === null) return "unparseable";
  return allOf(condition.checks.map((check) => evalCheck(check, value)));
}

function normalizeAddresses(value: FieldValue): FieldValue | null {
  if (value.kind === "absent" || value.kind === "unreadable") return value;
  if (value.kind === "single") {
    const address = addressOf(value.value);
    if (address === null) return null;
    return { kind: "single", value: address };
  }
  const addresses: string[] = [];
  for (const element of value.values) {
    const address = addressOf(element);
    if (address === null) return null;
    addresses.push(address);
  }
  return { kind: "list", values: addresses };
}

/** The normalized address, or null when the value is not an address. */
function addressOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return normalizeAddress(value);
}

export function evalCheck(check: Check, value: FieldValue): Outcome {
  if (value.kind === "absent") return false;
  if (value.kind === "unreadable") return "unreadable";
  switch (check.op) {
    case "equals":
      return equals(check.value, value);
    case "one_of": {
      const has = (v: unknown) => isScalar(v) && check.values.has(v);
      if (value.kind === "single") return has(value.value);
      return value.values.length > 0 && value.values.every(has);
    }
    case "any_of": {
      const has = (v: unknown) => isScalar(v) && check.values.has(v);
      if (value.kind === "single") return has(value.value);
      return value.values.some(has);
    }
    case "matches": {
      const test = (v: unknown) => typeof v === "string" && check.regex.matches(v);
      if (value.kind === "single") return test(value.value);
      return value.values.length > 0 && value.values.every(test);
    }
    case "any_domain_in":
    case "all_domain_in":
      return domainCheck(check.op, check.domains, value);
    case "max":
      if (value.kind === "single") return typeof value.value === "number" && value.value <= check.n;
      return value.values.length <= check.n;
  }
}

function equals(operand: Scalar | readonly Scalar[], value: FieldValue): boolean {
  if (value.kind === "absent" || value.kind === "unreadable") return false;
  if (isList(operand)) {
    return value.kind === "list" && sameSet(value.values, operand);
  }
  if (value.kind === "single") return value.value === operand;
  return sameSet(value.values, [operand]);
}

function isScalar(value: unknown): value is Scalar {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function isList(operand: Scalar | readonly Scalar[]): operand is readonly Scalar[] {
  return Array.isArray(operand);
}

function sameSet(values: readonly unknown[], operand: readonly Scalar[]): boolean {
  const left = new Set<unknown>(values);
  const right = new Set<unknown>(operand);
  if (left.size !== right.size) return false;
  for (const v of left) if (!right.has(v)) return false;
  return true;
}

type PresentValue = Exclude<FieldValue, { kind: "absent" } | { kind: "unreadable" }>;

/**
 * A single value may hold a header-style list (`a@x.com, b@y.com`); each
 * list element is read the same way. A value that isn't an address list is
 * unparseable; a list element whose path ran out (MISSING) has no domain.
 */
function domainCheck(
  op: "any_domain_in" | "all_domain_in",
  patterns: readonly DomainPattern[],
  value: PresentValue,
): Outcome {
  const elements = elementsOf(value);
  const inSet = (address: string) => patterns.some((p) => domainMatches(domainOf(address), p));
  let sawAny = false;
  let all = true;
  for (const element of elements) {
    if (element === MISSING) {
      all = false;
      continue;
    }
    if (typeof element !== "string") return "unparseable";
    const addresses = parseAddressList(element);
    if (addresses === null) return "unparseable";
    for (const address of addresses) {
      if (inSet(address)) sawAny = true;
      else all = false;
    }
  }
  if (op === "any_domain_in") return sawAny;
  return elements.length > 0 && all;
}

function elementsOf(value: PresentValue): readonly unknown[] {
  if (value.kind === "single") return [value.value];
  return value.values;
}
