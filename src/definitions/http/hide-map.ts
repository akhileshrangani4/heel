import type { HideCandidate, Hiding } from "../../core/hide.ts";
import type { Failure } from "../../util/result.ts";

/**
 * `x-heel-hide` on an OpenAPI operation: where the email-shaped items are in the operation's
 * JSON response, and where each item keeps its `from`, `to`, `subject`,
 * `labels` and body. Paths are a small, strict JSONPath subset:
 *
 * - `$` is the root (the response for `items`, the item for the fields);
 * - `.name` and `['name']` step into an object;
 * - `[*]` takes every element of an array, `[n]` one element.
 *
 * `items` ends in `[*]` (a list of items) or is `$` (the response is one
 * item). Anything else is refused when the file is read, so a mapping that
 * can't be applied never silently hides nothing. Pure.
 */

export interface HideMapping {
  items: string;
  /** Each item's id, for the owner's log of what heel hid; optional. */
  id?: string;
  from?: string;
  to?: string;
  subject?: string;
  labels?: string;
  body?: string;
}

type Step = { key: string } | { index: number } | { all: true };

const FIELDS = ["from", "to", "subject", "labels", "body"] as const;
/** Paths an `x-heel-hide` mapping may hold besides `items`. */
const PATHS = ["id", ...FIELDS] as const;

/** Parses a path into steps; anything outside the subset is a failure. */
export function parsePath(path: string): { ok: true; steps: Step[] } | Failure<"invalid_path"> {
  if (!path.startsWith("$")) {
    return { ok: false, code: "invalid_path", message: `"${path}" must start with $` };
  }
  const steps: Step[] = [];
  let rest = path.slice(1);
  while (rest !== "") {
    const dot = /^\.([A-Za-z_][A-Za-z0-9_-]*)/.exec(rest);
    const quoted = /^\['([^'\\]{1,200})'\]/.exec(rest);
    const all = /^\[\*\]/.exec(rest);
    const index = /^\[(0|[1-9][0-9]{0,5})\]/.exec(rest);
    if (dot !== null) steps.push({ key: dot[1] as string });
    else if (quoted !== null) steps.push({ key: quoted[1] as string });
    else if (all !== null) steps.push({ all: true });
    else if (index !== null) steps.push({ index: Number(index[1]) });
    else return { ok: false, code: "invalid_path", message: `"${path}" isn't a path heel reads` };
    rest = rest.slice((dot ?? quoted ?? all ?? index)?.[0].length ?? rest.length);
  }
  return { ok: true, steps };
}

/**
 * A path `parseHideMapping` already checked, as steps. Every stored mapping
 * was checked when its file was read, so one that doesn't parse is a bug.
 */
function checkedSteps(path: string): Step[] {
  const parsed = parsePath(path);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.steps;
}

/** Checks an `x-heel-hide` value from the file and returns it typed. */
export function parseHideMapping(
  raw: unknown,
  where: string,
): { ok: true; mapping: HideMapping } | Failure<"invalid_hide_mapping"> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      code: "invalid_hide_mapping",
      message: `${where}: x-heel-hide must be a mapping`,
    };
  }
  const value = raw as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (key !== "items" && !(PATHS as readonly string[]).includes(key)) {
      return {
        ok: false,
        code: "invalid_hide_mapping",
        message: `${where}: x-heel-hide has no field "${key}"`,
      };
    }
  }
  const mapping: Record<string, string> = {};
  for (const key of ["items", ...PATHS]) {
    const path = value[key];
    if (path === undefined) continue;
    if (typeof path !== "string") {
      return {
        ok: false,
        code: "invalid_hide_mapping",
        message: `${where}: x-heel-hide.${key} must be a path`,
      };
    }
    const parsed = parsePath(path);
    if (!parsed.ok) {
      return {
        ok: false,
        code: "invalid_hide_mapping",
        message: `${where}: x-heel-hide.${key}: ${parsed.message}`,
      };
    }
    mapping[key] = path;
  }
  const items = mapping["items"];
  if (items === undefined) {
    return {
      ok: false,
      code: "invalid_hide_mapping",
      message: `${where}: x-heel-hide needs items`,
    };
  }
  const steps = checkedSteps(items);
  if (steps.length > 0 && !("all" in (steps[steps.length - 1] as Step))) {
    return {
      ok: false,
      code: "invalid_hide_mapping",
      message: `${where}: x-heel-hide.items must be $ or end in [*]`,
    };
  }
  if (steps.slice(0, -1).some((s) => "all" in s)) {
    return {
      ok: false,
      code: "invalid_hide_mapping",
      message: `${where}: x-heel-hide.items may use [*] only at the end`,
    };
  }
  if (
    mapping["from"] === undefined &&
    mapping["to"] === undefined &&
    mapping["subject"] === undefined &&
    mapping["labels"] === undefined &&
    mapping["body"] === undefined
  ) {
    return {
      ok: false,
      code: "invalid_hide_mapping",
      message: `${where}: x-heel-hide maps no field`,
    };
  }
  return { ok: true, mapping: mapping as unknown as HideMapping };
}

/** Every value a path reaches; arrays reached by `[*]` are flattened. */
function select(root: unknown, steps: readonly Step[]): unknown[] {
  let nodes: unknown[] = [root];
  for (const step of steps) {
    const next: unknown[] = [];
    for (const node of nodes) {
      if ("all" in step) {
        if (Array.isArray(node)) next.push(...node);
      } else if ("index" in step) {
        if (Array.isArray(node) && step.index < node.length) next.push(node[step.index]);
      } else if (typeof node === "object" && node !== null && !Array.isArray(node)) {
        if (Object.hasOwn(node, step.key)) next.push((node as Record<string, unknown>)[step.key]);
      }
    }
    nodes = next;
  }
  return nodes;
}

/**
 * The strings a mapped path reaches: each node must be a string or a list
 * of strings, and the path must reach at least one node. Anything else is
 * null, so the item counts as unreadable and hides (fails closed): an agent
 * that asks the API to leave a field out (`?fields=...`) can't make an item
 * look like one that matches no hide entry.
 */
function strings(item: unknown, path: string): string[] | null {
  const nodes = select(item, checkedSteps(path));
  if (nodes.length === 0) return null;
  const out: string[] = [];
  for (const node of nodes) {
    if (typeof node === "string") out.push(node);
    else if (Array.isArray(node) && node.every((x) => typeof x === "string")) out.push(...node);
    else return null;
  }
  return out;
}

/** An item's id through the mapping's `id` path: one string or number, else null. */
export function itemId(item: unknown, mapping: HideMapping): string | null {
  if (mapping.id === undefined) return null;
  const nodes = select(item, checkedSteps(mapping.id));
  const [node] = nodes;
  if (nodes.length !== 1) return null;
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  return null;
}

/** No body mapped: unreadable, so a looks_like entry hides it. */
function mappedBody(mapping: HideMapping, body: string[]) {
  if (mapping.body === undefined) {
    return { body: "", bodyFormat: "text" as const, unreadable: "unparseable" as const };
  }
  return { body: body.join("\n"), bodyFormat: "text" as const };
}

/**
 * One item as hiding sees it, or null when a mapped field can't be read
 * plainly (the caller hides it). `withBody` only when an entry uses
 * `looks_like`. More than one `from` is unreadable; every body string is
 * judged, joined.
 */
export function candidateOf(
  item: unknown,
  mapping: HideMapping,
  withBody: boolean,
): HideCandidate | null {
  const read = (path: string | undefined) => {
    if (path === undefined) return [];
    return strings(item, path);
  };
  const from = read(mapping.from);
  const subject = read(mapping.subject);
  const to = read(mapping.to);
  const labels = read(mapping.labels);
  const body = read(mapping.body);
  if (from === null || subject === null || to === null || labels === null || body === null) {
    return null;
  }
  if (from.length > 1 || subject.length > 1) return null;
  return {
    id: itemId(item, mapping),
    from: from[0]?.toLowerCase() ?? null,
    to: to.map((a) => a.toLowerCase()),
    subject: subject[0] ?? null,
    labels,
    ...(withBody && { body: mappedBody(mapping, body) }),
  };
}

export type Filtered =
  | { kind: "list"; value: unknown; hidden: number }
  /** The response is one item and it is hidden. */
  | { kind: "hidden_item" }
  /** The items path doesn't reach a list: the shape isn't what the file says. */
  | { kind: "unreadable" };

/** Removes hidden items from a response; nothing else in it changes. */
export function filterResponse(
  response: unknown,
  mapping: HideMapping,
  hiding: Pick<Hiding, "isHidden" | "unjudged" | "needsBody">,
): Filtered {
  const hidden = (item: unknown): boolean => {
    const candidate = candidateOf(item, mapping, hiding.needsBody);
    if (candidate === null) return hiding.unjudged(itemId(item, mapping));
    return hiding.isHidden(candidate);
  };
  const steps = checkedSteps(mapping.items);
  if (steps.length === 0) {
    if (hidden(response)) return { kind: "hidden_item" };
    return { kind: "list", value: response, hidden: 0 };
  }
  const parents = select(response, steps.slice(0, -1));
  if (parents.length !== 1 || !Array.isArray(parents[0])) return { kind: "unreadable" };
  const list = parents[0] as unknown[];
  const kept = list.filter((item) => !hidden(item));
  const count = list.length - kept.length;
  list.splice(0, list.length, ...kept);
  return { kind: "list", value: response, hidden: count };
}
