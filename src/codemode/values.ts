import type { Failure } from "../util/result.ts";

/**
 * Python values as they leave Monty, turned into plain JSON values.
 * Monty hands dicts over as `Map`s, which `JSON.stringify` would silently
 * turn into `{}`, so what a rule checked would differ from what the script
 * wrote. Pure.
 *
 * - A dict becomes an object; a key that isn't a string is refused.
 * - An int past JavaScript's safe range is refused in arguments (it can't
 *   be sent as the script wrote it) and shown as a string in output.
 * - Anything else that isn't JSON (sets, bytes, objects) is refused.
 * - A `__proto__` key is refused rather than dropped, so a rule never checks
 *   less than the script sent.
 * - A value bigger than `MAX_VALUE_SIZE` is refused as it is walked. A list
 *   holding the same string 450 times is small inside Monty but 450 copies
 *   here, so the size is counted on the way, not checked at the end.
 */

const MAX_DEPTH = 64;
/** Roughly the bytes one value may take once sent: characters, plus a little per item. */
export const MAX_VALUE_SIZE = 8 * 1024 * 1024;
const PER_ITEM = 8;

export type PlainValue = { ok: true; value: unknown } | Failure<"not_sendable">;

function sizeOf(value: unknown): number {
  if (typeof value === "string") return value.length + PER_ITEM;
  return PER_ITEM;
}

/** A Map's or a plain object's entries; null for anything else, which can't be sent. */
function entriesOf(value: unknown): [unknown, unknown][] | null {
  if (value instanceof Map) return [...value.entries()];
  if (
    typeof value === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    return Object.entries(value as Record<string, unknown>);
  }
  return null;
}

export function plainValue(
  value: unknown,
  mode: "argument" | "output",
  depth = 0,
  budget = { left: MAX_VALUE_SIZE },
): PlainValue {
  if (depth > MAX_DEPTH) {
    return { ok: false, code: "not_sendable", message: "the value is nested too deeply" };
  }
  budget.left -= sizeOf(value);
  if (budget.left < 0) {
    return { ok: false, code: "not_sendable", message: "the value is too large to send" };
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return { ok: true, value };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return { ok: false, code: "not_sendable", message: "the value isn't a finite number" };
    }
    return { ok: true, value };
  }
  if (typeof value === "bigint") {
    if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return { ok: true, value: Number(value) };
    }
    if (mode === "output") return { ok: true, value: value.toString() };
    return { ok: false, code: "not_sendable", message: "an int argument is too large to send" };
  }
  if (value === undefined) return { ok: true, value: null };
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) {
      const plain = plainValue(item, mode, depth + 1, budget);
      if (!plain.ok) return plain;
      items.push(plain.value);
    }
    return { ok: true, value: items };
  }
  const entries = entriesOf(value);
  if (entries === null) {
    return { ok: false, code: "not_sendable", message: "the value can't be sent as JSON" };
  }
  const out: Record<string, unknown> = Object.create(null);
  for (const [key, v] of entries) {
    if (typeof key !== "string") {
      return { ok: false, code: "not_sendable", message: "a dict key isn't a string" };
    }
    if (key === "__proto__") {
      return { ok: false, code: "not_sendable", message: "a dict key can't be __proto__" };
    }
    budget.left -= key.length;
    const plain = plainValue(v, mode, depth + 1, budget);
    if (!plain.ok) return plain;
    out[key] = plain.value;
  }
  // A plain object again, so callers see an ordinary record (the null prototype only guarded the writes).
  return { ok: true, value: { ...out } };
}
