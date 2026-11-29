/**
 * Pure helpers for `pnpm results:drift`: find every `ok: false` object and
 * type in a source file, and which of them lack the `code` and `message`
 * that ADR 0007 asks of a failure.
 */
import { parseSync } from "oxc-parser";

/** One `{ ok: false, ... }` object literal, type literal or interface. */
export interface FailureSite {
  file: string;
  line: number;
  /** The keys written out, in source order. A spread shows as `...`. */
  keys: readonly string[];
  /** The direct first argument of a `.json(...)` call: an HTTP response body. */
  jsonBody: boolean;
}

/**
 * A kind of `ok: false` that is not a function's failure. A site matches when
 * it sits in one of `files`, its keys are exactly `keys` (a trailing `?`
 * marks one that may be left out), and, if `jsonBody` is set, it is a body.
 */
export interface Exemption {
  why: string;
  files: readonly string[];
  keys: readonly string[];
  jsonBody?: true;
}

type Node = { type: string; start: number; end: number; [key: string]: unknown };

function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string"
  );
}

function keyName(key: unknown): string | undefined {
  if (!isNode(key)) return undefined;
  if (key.type === "Identifier") return String(key["name"]);
  if (key.type === "Literal") return String(key["value"]);
  return undefined;
}

/** `false`, also through `as const`, `satisfies` and parentheses. */
function isFalseValue(value: unknown): boolean {
  if (!isNode(value)) return false;
  if (value.type === "Literal") return value["value"] === false;
  if (
    value.type === "TSAsExpression" ||
    value.type === "TSSatisfiesExpression" ||
    value.type === "ParenthesizedExpression"
  ) {
    return isFalseValue(value["expression"]);
  }
  return false;
}

function isFalseType(member: Node): boolean {
  const annotation = member["typeAnnotation"];
  if (!isNode(annotation)) return false;
  const type = annotation["typeAnnotation"];
  if (!isNode(type) || type.type !== "TSLiteralType") return false;
  return isFalseValue(type["literal"]);
}

/** Keys of an object literal, or undefined if it has no `ok: false`. */
function objectKeys(node: Node): string[] | undefined {
  const keys: string[] = [];
  let failure = false;
  for (const property of node["properties"] as Node[]) {
    if (property.type === "SpreadElement") {
      keys.push("...");
      continue;
    }
    const name = keyName(property["key"]) ?? "[computed]";
    keys.push(name);
    if (name === "ok" && isFalseValue(property["value"])) failure = true;
  }
  if (!failure) return undefined;
  return keys;
}

/** Keys of a type literal or interface body, or undefined if it has no `ok: false`. */
function typeKeys(members: Node[]): string[] | undefined {
  const keys: string[] = [];
  let failure = false;
  for (const member of members) {
    if (member.type !== "TSPropertySignature") continue;
    const name = keyName(member["key"]) ?? "[computed]";
    keys.push(name);
    if (name === "ok" && isFalseType(member)) failure = true;
  }
  if (!failure) return undefined;
  return keys;
}

function isJsonBody(node: Node, parent: Node | undefined): boolean {
  if (parent?.type !== "CallExpression") return false;
  const args = parent["arguments"] as Node[];
  const callee = parent["callee"];
  if (args[0] !== node || !isNode(callee) || callee.type !== "MemberExpression") return false;
  return keyName(callee["property"]) === "json";
}

/** Type references whose type arguments pick members out of a union. */
const FILTERS = new Set(["Extract", "Exclude"]);

/** Every `ok: false` object or type in `source`. */
export function findFailureSites(file: string, source: string): FailureSite[] {
  const parsed = parseSync(file, source);
  if (parsed.errors.length > 0) {
    throw new Error(`${file}: ${parsed.errors[0]?.message ?? "parse error"}`);
  }
  const sites: FailureSite[] = [];
  // `{ ok: false }` in `Extract<R, { ok: false }>` picks a member; it declares no shape.
  const filters = new Set<Node>();
  const lineOf = (offset: number) => source.slice(0, offset).split("\n").length;

  function visit(node: Node, parent: Node | undefined): void {
    if (node.type === "TSTypeReference" && FILTERS.has(keyName(node["typeName"]) ?? "")) {
      const args = node["typeArguments"];
      if (isNode(args)) for (const arg of args["params"] as Node[]) filters.add(arg);
    }
    let keys: string[] | undefined;
    if (node.type === "ObjectExpression") keys = objectKeys(node);
    if (node.type === "TSTypeLiteral" && !filters.has(node)) {
      keys = typeKeys(node["members"] as Node[]);
    }
    if (node.type === "TSInterfaceBody") keys = typeKeys(node["body"] as Node[]);
    if (keys !== undefined) {
      sites.push({ file, line: lineOf(node.start), keys, jsonBody: isJsonBody(node, parent) });
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (isNode(child)) visit(child, node);
      } else if (isNode(value)) {
        visit(value, node);
      }
    }
  }

  visit(parsed.program as unknown as Node, undefined);
  return sites;
}

function hasShape(keys: readonly string[], pattern: readonly string[]): boolean {
  const required = pattern.filter((key) => !key.endsWith("?"));
  const allowed = new Set(pattern.map((key) => key.replace(/\?$/, "")));
  return keys.every((key) => allowed.has(key)) && required.every((key) => keys.includes(key));
}

function inPath(file: string, path: string): boolean {
  return file === path || (path.endsWith("/") && file.startsWith(path));
}

/** The exemption path that covers `site`, or undefined. */
function matchedPath(site: FailureSite, exemption: Exemption): string | undefined {
  if (exemption.jsonBody && !site.jsonBody) return undefined;
  if (!hasShape(site.keys, exemption.keys)) return undefined;
  return exemption.files.find((path) => inPath(site.file, path));
}

/** A failure written out in full: `code` and `message` among its keys. */
function isWellFormed(site: FailureSite): boolean {
  return site.keys.includes("code") && site.keys.includes("message");
}

export interface ShapeReport {
  /** Failures without `code` or `message` that no exemption covers. */
  drift: FailureSite[];
  /** Exemption paths that cover nothing: remove them. */
  unused: { why: string; path: string }[];
}

export function checkFailureSites(
  sites: readonly FailureSite[],
  exemptions: readonly Exemption[],
): ShapeReport {
  const used = new Set<string>();
  const drift: FailureSite[] = [];
  for (const site of sites) {
    if (isWellFormed(site)) continue;
    let covered = false;
    for (const [index, exemption] of exemptions.entries()) {
      const path = matchedPath(site, exemption);
      if (path === undefined) continue;
      used.add(`${index} ${path}`);
      covered = true;
      break;
    }
    if (!covered) drift.push(site);
  }
  const unused = exemptions.flatMap((exemption, index) =>
    exemption.files
      .filter((path) => !used.has(`${index} ${path}`))
      .map((path) => ({ why: exemption.why, path })),
  );
  return { drift, unused };
}
