import { z } from "zod";

/** Pieces the rules schema files share. */

export const nonEmpty = <T extends z.ZodType>(item: T) =>
  z.array(item).min(1, { error: "needs at least one value" });

/** A condition is a scalar shorthand for `equals`, or an object of operators. */
export function condition<S extends z.ZodType, O extends z.ZodType>(
  shorthand: S,
  ops: O,
  what: string,
) {
  return z.union([shorthand, ops], {
    error: `expected ${what}, or an object of operators`,
  });
}

/**
 * Provider fields, each typed, so a rule value of the wrong type is a
 * load error rather than a condition that silently never matches.
 */
export const textOf = (value: z.ZodType<string, string>, what: string, id: string) =>
  condition(
    value,
    z.strictObject({
      equals: value.optional(),
      one_of: nonEmpty(value).optional(),
      any_of: nonEmpty(value).optional(),
      matches: z.string().optional(),
    }),
    what,
  ).meta({ id });
