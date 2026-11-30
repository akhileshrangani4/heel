import { z } from "zod";
import { HTTP_METHODS } from "./openapi.ts";

/**
 * The operations of an HTTP account whose responses heel can't hide in:
 * no `x-heel-hide` mapping, so the response has no shape heel knows (I-46).
 * An operation marked `x-heel-kind: write` is left out, since a mapping is
 * allowed only on reads. Pure; any other account kind has none.
 */

const Settings = z.object({
  transport: z.literal("http"),
  operations: z
    .array(
      z.object({
        method: z.enum(HTTP_METHODS),
        template: z.string(),
        kind: z.enum(["read", "write"]).optional(),
        hide: z.unknown().optional(),
      }),
    )
    .default([]),
});

/** Each one as `<METHOD> <path template>`, in the file's order. */
export function unhideableOperations(settings: Record<string, unknown>): string[] {
  const parsed = Settings.safeParse(settings);
  if (!parsed.success) return [];
  return parsed.data.operations
    .filter((op) => op.kind !== "write" && op.hide === undefined)
    .map((op) => `${op.method} ${op.template}`);
}
