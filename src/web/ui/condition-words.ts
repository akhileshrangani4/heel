export type Condition = unknown;

/** `a`, `a or b`, `a, b or c`. */
export function either(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** `a`, `a and b`, `a, b and c`. */
export function both(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function isOps(value: Condition): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function show(value: unknown): string {
  if (Array.isArray(value)) return both(value.map(String));
  return String(value);
}

/**
 * The values a text condition names, mapped through `name`, when it only
 * lists values (a scalar, equals, one_of or any_of). Null for anything else,
 * which the caller then spells out.
 */
export function listed(condition: Condition, name: (value: string) => string): string | null {
  if (!isOps(condition)) return name(String(condition));
  const keys = Object.keys(condition);
  if (keys.length !== 1) return null;
  const [op] = keys;
  const value = condition[op as string];
  if (op === "equals" && !Array.isArray(value)) return name(String(value));
  if ((op === "one_of" || op === "any_of") && Array.isArray(value)) {
    return either(value.map((v) => name(String(v))));
  }
  return null;
}

/** Any condition as words after its key: `is x`, `is one of a or b`, `matches /re/`. */
export function spelled(condition: Condition): string {
  if (!isOps(condition)) return `is ${String(condition)}`;
  const parts = Object.entries(condition).map(([op, value]) => {
    switch (op) {
      case "equals":
        return `is ${show(value)}`;
      case "one_of":
        return `is ${either((value as unknown[]).map(String))}`;
      case "any_of":
        return `includes ${either((value as unknown[]).map(String))}`;
      case "matches":
        return `matches /${String(value)}/`;
      case "max":
        return `is at most ${String(value)}`;
      case "any_domain_in":
        return `has an address at ${either((value as unknown[]).map(String))}`;
      case "all_domain_in":
        return `is all at ${either((value as unknown[]).map(String))}`;
      default:
        return `${op} ${show(value)}`;
    }
  });
  return both(parts);
}
