import type { Call } from "./call.ts";
import { normalizeAddress } from "./rules/address.ts";

/**
 * How a learned rule's match is written: the recipients its calls shared,
 * read the same way for grouping and for the condition, and the asking
 * rule's match combined with its own. Pure.
 */

export type Recipients =
  | { kind: "absent" }
  | { kind: "unreadable" }
  | { kind: "none" }
  | { kind: "addresses"; values: string[] };

export function recipientsOf(call: Call): Recipients {
  if (call.recipients === undefined) return { kind: "absent" };
  const addresses: string[] = [];
  for (const recipient of call.recipients) {
    const address = normalizeAddress(recipient);
    if (address === null) return { kind: "unreadable" };
    addresses.push(address);
  }
  if (addresses.length === 0) return { kind: "none" };
  return { kind: "addresses", values: [...new Set(addresses)].sort() };
}

export function recipientsKey(r: Recipients): string {
  if ("values" in r) return `${r.kind}:${r.values.join(",")}`;
  return r.kind;
}

export function recipientsCondition(r: Recipients): unknown {
  switch (r.kind) {
    case "none":
      // An absent field fails every check, so this matches only an empty list.
      return { max: 0 };
    case "addresses":
      // Exactly this set: not a subset of it, not a whole domain.
      return { equals: r.values };
    default:
      return undefined;
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The asker's match with ours added: a call must pass both. Where both name
 * a key, ours is a literal value those calls had, which the asker's condition
 * on that key already accepted, so ours is the narrower one. Recipients
 * conditions combine when their operators don't overlap. Null when they
 * can't be combined.
 */
export function combined(
  asker: Readonly<Record<string, unknown>>,
  ours: Record<string, unknown>,
): Record<string, unknown> | null {
  const match: Record<string, unknown> = { ...asker };
  for (const [key, value] of Object.entries(ours)) {
    const theirs = match[key];
    if (theirs === undefined || sameValue(theirs, value)) {
      match[key] = value;
    } else if (key !== "recipients" && typeof value === "string") {
      match[key] = value;
    } else if (
      key === "recipients" &&
      isObject(theirs) &&
      isObject(value) &&
      Object.keys(value).every((op) => !(op in theirs))
    ) {
      match[key] = { ...theirs, ...value };
    } else {
      return null;
    }
  }
  return match;
}
