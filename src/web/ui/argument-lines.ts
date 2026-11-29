import { isRecord, strings } from "./summary.ts";

/** One argument as the readable view lists it. Full values; nothing is shortened. */
export interface ArgumentLine {
  name: string;
  value: string;
  /** Long or structured values are shown as a block rather than inline. */
  block: boolean;
  /** null, "", [] or {}: the page names these on one line instead of a row each. */
  empty?: true;
}

/**
 * Who or what a call reaches, then what it says, then everything else by
 * name. The definitions don't rank their fields yet; until they do, these
 * common names put the target and the content first for most tools.
 */
const TARGET_FIELDS = [
  "to",
  "recipient",
  "recipients",
  "channel",
  "repo",
  "number",
  "team",
  "customer",
  "payment_intent",
  "amount",
  "title",
  "subject",
  "name",
  "path",
  "url",
];
const CONTENT_FIELDS = ["text", "body", "message", "description", "content", "comment"];

function fieldRank(name: string): number {
  const target = TARGET_FIELDS.indexOf(name);
  if (target >= 0) return target;
  const content = CONTENT_FIELDS.indexOf(name);
  if (content >= 0) return 100 + content;
  return 200;
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  return isRecord(value) && Object.keys(value).length === 0;
}

/**
 * Top-level arguments as name and value, for tools without a dedicated view:
 * the target first, then the content, then the rest by name. Empty values
 * are marked so the page can list them on one line. Full values; nothing is
 * shortened (I-57).
 */
export function argumentLines(args: unknown): ArgumentLine[] {
  if (!isRecord(args)) {
    return [{ name: "value", value: JSON.stringify(args, null, 2) ?? "null", block: true }];
  }
  return Object.keys(args)
    .sort(byRankThenName)
    .map((name): ArgumentLine => {
      const value = args[name];
      const line = lineFor(name, value);
      if (isEmpty(value)) return { ...line, empty: true };
      return line;
    });
}

function byRankThenName(a: string, b: string): number {
  const rank = fieldRank(a) - fieldRank(b);
  if (rank !== 0) return rank;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function listValue(list: readonly string[]): string {
  if (list.length === 0) return "none";
  return list.join(", ");
}

function lineFor(name: string, value: unknown): ArgumentLine {
  if (typeof value === "string") {
    return { name, value, block: value.length > 80 || value.includes("\n") };
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return { name, value: String(value), block: false };
  }
  const list = strings(value);
  if (list !== null && list.every((v) => v.length <= 80)) {
    return { name, value: listValue(list), block: false };
  }
  return { name, value: JSON.stringify(value, null, 2) ?? "", block: true };
}
