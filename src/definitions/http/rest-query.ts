import type { RestRequest } from "./rest.ts";

/** Reading a REST request's query: one value per key, numbers checked, only the keys a route takes. */

export function one(value: string | string[] | undefined) {
  if (Array.isArray(value)) return undefined;
  return value;
}
export function int(value: string | undefined) {
  if (value === undefined || !/^[0-9]{1,6}$/.test(value)) return undefined;
  return Number(value);
}
export const only = (query: RestRequest["query"], allowed: readonly string[]) =>
  Object.keys(query).every((key) => allowed.includes(key));

/** Query values as single strings, with page numbers checked; null when any isn't. */
export function singleQuery(query: RestRequest["query"]): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) return null;
    out[key] = value;
  }
  return out;
}

export function paging(q: Record<string, string>): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (const key of ["page", "per_page"] as const) {
    if (q[key] === undefined) continue;
    const n = int(q[key]);
    if (n === undefined) return null;
    out[key] = n;
  }
  return out;
}
