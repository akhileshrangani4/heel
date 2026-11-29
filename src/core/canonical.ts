import { createHash } from "node:crypto";
import type { Failure } from "../util/result.ts";

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) for the JSON values heel hashes:
 * rule content (standing approvals bind to it) and the canonical call hash. Object keys are sorted by UTF-16 code units and numbers use the
 * ECMAScript serialization, which is what `JSON.stringify` already produces
 * for finite numbers and strings.
 *
 * Anything JSON can't represent exactly (undefined at the top, NaN, bigint,
 * functions, class instances, lone surrogates) has no canonical form instead
 * of being coerced, so two different values can never share a hash by accident.
 */
export function canonicalJson(
  value: unknown,
): { ok: true; json: string } | Failure<"not_canonical"> {
  if (value === null || typeof value === "boolean") {
    return { ok: true, json: JSON.stringify(value) };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return { ok: false, code: "not_canonical", message: `JCS has no form for ${value}` };
    }
    return { ok: true, json: JSON.stringify(value) };
  }
  if (typeof value === "string") {
    if (!value.isWellFormed()) {
      return {
        ok: false,
        code: "not_canonical",
        message: "JCS strings must be well-formed Unicode",
      };
    }
    return { ok: true, json: JSON.stringify(value) };
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const item of value) {
      const canonical = canonicalJson(item ?? null);
      if (!canonical.ok) return canonical;
      items.push(canonical.json);
    }
    return { ok: true, json: `[${items.join(",")}]` };
  }
  if (typeof value === "object" && isPlainObject(value)) {
    const keys = Object.keys(value)
      .filter((key) => Reflect.get(value, key) !== undefined)
      .sort();
    const members: string[] = [];
    for (const key of keys) {
      const name = canonicalJson(key);
      if (!name.ok) return name;
      const member = canonicalJson(Reflect.get(value, key));
      if (!member.ok) return member;
      members.push(`${name.json}:${member.json}`);
    }
    return { ok: true, json: `{${members.join(",")}}` };
  }
  return {
    ok: false,
    code: "not_canonical",
    message: `JCS cannot canonicalize a value of type ${typeof value}`,
  };
}

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Lower-case hex SHA-256 of canonical JSON text. */
export function sha256Hex(json: string): string {
  return createHash("sha256").update(json, "utf8").digest("hex");
}

/**
 * Lower-case hex SHA-256 of a value's canonical JSON; throws on a value with
 * none. Rule content, hide entries and stored requests are hashed here. An
 * agent's arguments go through `callHash`, which returns the failure so the
 * pipeline can deny the call.
 */
export function canonicalHash(value: unknown): string {
  const canonical = canonicalJson(value);
  if (!canonical.ok) throw new TypeError(canonical.message);
  return sha256Hex(canonical.json);
}
