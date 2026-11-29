/**
 * A built-in tool's `returns` (keys only: `{"issues": [{"number", ...}, ...],
 * "next"}`) as the JSON Schema MCP lists as its `outputSchema`, so a
 * client's own code mode can rely on a result's shape.
 *
 * The schema is deliberately loose: an object, its keys described, none
 * required, others allowed. A result always fits it, so a client that
 * checks results never rejects one, and heel's own answers (a denial, an
 * ask) are error results, which clients don't check against it. A `returns`
 * that doesn't start with an object, or that doesn't parse, gives no schema.
 */

type Schema = Record<string, unknown>;

/** Pure: the schema for `returns`, or null. */
export function returnsSchema(returns: string): Schema | null {
  const start = returns.indexOf("{");
  // Only a returns that is an object from the start: "GitHub's answer as it came" has none.
  if (start < 0 || returns.slice(0, start).trim().endsWith("as it came")) return null;
  const schema = new Parser(returns, start).value();
  if (schema?.["type"] === "object") return schema;
  return null;
}

/** Reads the keys-only notation; each step is null where the text doesn't parse. */
class Parser {
  #text: string;
  #at: number;

  constructor(text: string, at: number) {
    this.#text = text;
    this.#at = at;
  }

  #skip(): void {
    while (this.#at < this.#text.length && /\s/.test(this.#text[this.#at] ?? "")) this.#at += 1;
  }

  #peek(): string {
    this.#skip();
    return this.#text[this.#at] ?? "";
  }

  /** Steps past `char`; false when it isn't next. */
  #expect(char: string): boolean {
    if (this.#peek() !== char) return false;
    this.#at += 1;
    return true;
  }

  #key(): string | null {
    if (!this.#expect('"')) return null;
    const end = this.#text.indexOf('"', this.#at);
    if (end < 0) return null;
    const key = this.#text.slice(this.#at, end);
    this.#at = end + 1;
    return key;
  }

  value(): Schema | null {
    const next = this.#peek();
    if (next === "{") return this.#object();
    if (next === "[") return this.#array();
    if (this.#text.startsWith("str", this.#at)) {
      this.#at += 3;
      return { type: "string" };
    }
    return null;
  }

  #object(): Schema | null {
    this.#expect("{");
    const properties: Record<string, Schema> = {};
    while (this.#peek() !== "}") {
      const key = this.#key();
      if (key === null) return null;
      if (this.#peek() === ":") {
        this.#at += 1;
        const value = this.value();
        if (value === null) return null;
        properties[key] = value;
      } else {
        properties[key] = {};
      }
      if (this.#peek() === ",") this.#at += 1;
    }
    this.#expect("}");
    return { type: "object", properties };
  }

  #array(): Schema | null {
    this.#expect("[");
    const items = this.value();
    if (items === null) return null;
    // `, ...` after the first item says "more of the same".
    if (this.#peek() === ",") {
      this.#at += 1;
      this.#skip();
      if (this.#text.startsWith("...", this.#at)) this.#at += 3;
    }
    if (!this.#expect("]")) return null;
    return { type: "array", items };
  }
}
