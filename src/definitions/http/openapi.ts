import { parse } from "yaml";
import type { Failure } from "../../util/result.ts";
import { type HideMapping, parseHideMapping } from "./hide-map.ts";

/**
 * The parts of an OpenAPI 3.0 or 3.1 file heel uses for an HTTP account:
 * each operation's method and path
 * template, its `operationId`, and the `x-heel-action` and `x-heel-kind`
 * extensions that name what it does. Everything else in the file is
 * ignored. Pure.
 */

export const HTTP_METHODS = [
  "GET",
  "PUT",
  "POST",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "PATCH",
  "TRACE",
] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface Operation {
  method: HttpMethod;
  /** As written in the file, e.g. `/repos/{owner}/{repo}/pulls`. */
  template: string;
  operationId?: string;
  /** From `x-heel-action`; absent means rules match on method and path only. */
  action?: string;
  /** From `x-heel-kind`. Only an explicit `read` makes a call `kind: read` (I-20). */
  kind?: "read" | "write";
  /** From `x-heel-hide`: where email-shaped items are in the response. */
  hide?: HideMapping;
}

type OpenApiFailure = Failure<"invalid_openapi">;

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/** Parses an OpenAPI document (YAML or JSON) into its operations. */
export function parseOpenApi(text: string): { ok: true; operations: Operation[] } | OpenApiFailure {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return {
      ok: false,
      code: "invalid_openapi",
      message: "the OpenAPI file isn't valid YAML or JSON",
    };
  }
  if (typeof doc !== "object" || doc === null) {
    return { ok: false, code: "invalid_openapi", message: "the OpenAPI file is empty" };
  }
  const version = (doc as Record<string, unknown>)["openapi"];
  if (typeof version !== "string" || !/^3\.[01]\.\d+$/.test(version)) {
    return { ok: false, code: "invalid_openapi", message: "heel reads OpenAPI 3.0 and 3.1 files" };
  }
  const paths = (doc as Record<string, unknown>)["paths"];
  if (typeof paths !== "object" || paths === null) {
    return { ok: false, code: "invalid_openapi", message: "the OpenAPI file has no paths" };
  }
  const operations: Operation[] = [];
  for (const [template, item] of Object.entries(paths)) {
    if (!template.startsWith("/") || typeof item !== "object" || item === null) continue;
    for (const [key, op] of Object.entries(item as Record<string, unknown>)) {
      const method = key.toUpperCase();
      if (
        !(HTTP_METHODS as readonly string[]).includes(method) ||
        typeof op !== "object" ||
        op === null
      ) {
        continue;
      }
      const read = readOperation(method as HttpMethod, template, op as Record<string, unknown>);
      if (!read.ok) return read;
      operations.push(read.operation);
    }
  }
  return { ok: true, operations };
}

/** One operation's heel extensions, checked. */
function readOperation(
  method: HttpMethod,
  template: string,
  o: Record<string, unknown>,
): { ok: true; operation: Operation } | OpenApiFailure {
  const action = o["x-heel-action"];
  const kind = o["x-heel-kind"];
  if (action !== undefined && (typeof action !== "string" || !ACTION.test(action))) {
    return {
      ok: false,
      code: "invalid_openapi",
      message: `${method} ${template}: x-heel-action must look like service.verb`,
    };
  }
  if (kind !== undefined && kind !== "read" && kind !== "write") {
    return {
      ok: false,
      code: "invalid_openapi",
      message: `${method} ${template}: x-heel-kind must be read or write`,
    };
  }
  let hide: HideMapping | undefined;
  if (o["x-heel-hide"] !== undefined && kind !== "read") {
    // A write aimed at a hidden item would run before its answer could be hidden (I-42).
    return {
      ok: false,
      code: "invalid_openapi",
      message: `${method} ${template}: x-heel-hide is only for x-heel-kind: read`,
    };
  }
  if (o["x-heel-hide"] !== undefined) {
    const parsed = parseHideMapping(o["x-heel-hide"], `${method} ${template}`);
    if (!parsed.ok) return { ok: false, code: "invalid_openapi", message: parsed.message };
    hide = parsed.mapping;
  }
  return {
    ok: true,
    operation: {
      method,
      template,
      ...(hide !== undefined && { hide }),
      ...(typeof o["operationId"] === "string" && { operationId: o["operationId"] }),
      ...(typeof action === "string" && { action }),
      ...((kind === "read" || kind === "write") && { kind }),
    },
  };
}

/** Whether a template segment is one `{param}`. */
const isParam = (part: string) => /^\{[^/{}]+\}$/.test(part);

function sameLiteral(part: string, segment: string, fold: boolean): boolean {
  if (fold) return part.toLowerCase() === segment.toLowerCase();
  return part === segment;
}

/**
 * Which segments of `path` a template matches literally, from the left, or
 * null when it doesn't match. `fold` compares literals ignoring case.
 */
function literalMask(template: string, path: string, fold: boolean): boolean[] | null {
  const parts = template.split("/").slice(1);
  const segments = path.split("/").slice(1);
  if (parts.length !== segments.length) return null;
  const mask: boolean[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    const segment = segments[i] as string;
    if (isParam(part)) {
      if (segment === "") return null;
      mask.push(false);
    } else if (sameLiteral(part, segment, fold)) {
      mask.push(true);
    } else {
      return null;
    }
  }
  return mask;
}

/** Earlier literal segments win: `/a/b/{y}` beats `/a/{x}/c` for `/a/b/c`. */
function moreSpecific(a: boolean[], b: boolean[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] === true;
  }
  return false;
}

/**
 * The operation a request is, or null. A `{param}` matches exactly one
 * non-empty segment. When several templates match, the one whose literal
 * segments come first wins, so `/users/me` beats `/users/{id}` and the
 * choice never depends on the order of the file.
 */
export function matchOperation(
  operations: readonly Operation[],
  method: string,
  path: string,
): Operation | null {
  let best: { op: Operation; mask: boolean[] } | null = null;
  for (const op of operations) {
    if (op.method !== method) continue;
    const mask = literalMask(op.template, path, false);
    if (mask !== null && (best === null || moreSpecific(mask, best.mask))) best = { op, mask };
  }
  return best?.op ?? null;
}

/**
 * Whether a request would match a template only when case is ignored
 * (`/Tickets/42` for `/tickets/{id}`). Many servers route it the same way,
 * so it would run as an operation its rules never saw; heel refuses it.
 */
export function matchesOnlyIgnoringCase(
  operations: readonly Operation[],
  method: string,
  path: string,
): boolean {
  if (matchOperation(operations, method, path) !== null) return false;
  return operations.some(
    (op) => op.method === method && literalMask(op.template, path, true) !== null,
  );
}
