import { z } from "zod";
import { FIXED_MATCH_KEYS, NAMED_KEY_PATTERN, PATH_KEY_PATTERN, RulesFile } from "./schema.ts";

/**
 * The JSON Schema for editor completion (`heel rules schema`) and the
 * committed `schema/heel-rules.schema.json`. Zod can't express "fixed keys or
 * a dotted prefix" for match keys, so `propertyNames` is added here from the
 * same constants the compiler uses.
 */
function rulesJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(RulesFile, { io: "input", target: "draft-2020-12" });
  const defs = schema.$defs;
  const match = defs?.["Match"];
  if (match === undefined || typeof match === "boolean") {
    throw new Error("rules JSON Schema has no Match definition");
  }
  match.propertyNames = {
    anyOf: [
      { enum: [...FIXED_MATCH_KEYS] },
      { pattern: PATH_KEY_PATTERN },
      { pattern: NAMED_KEY_PATTERN },
    ],
  };
  return schema;
}

/** The exact bytes committed as `schema/heel-rules.schema.json`. */
export function renderRulesJsonSchema(): string {
  return `${JSON.stringify(rulesJsonSchema(), null, 2)}\n`;
}
