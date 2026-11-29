import type { Tool } from "@modelcontextprotocol/server";

/**
 * Tool names on heel's MCP endpoints. Pure.
 *
 * - `/mcp/<account>` lists one account's tools under their own names.
 * - `/mcp?tools=direct` lists every account's tools as `<account>__<tool>`.
 *   Aliases can't contain `_` (they become Python module names), so the first
 *   `__` always ends the alias, even when the tool name has `__` in it.
 * - Both list `heel_status`, which is heel's own and can't be shadowed.
 */

const SEPARATOR = "__";

export function directName(alias: string, tool: string): string {
  return `${alias}${SEPARATOR}${tool}`;
}

/** The account and tool a direct name points at; null when it has no `__`. */
export function splitDirectName(name: string): { alias: string; tool: string } | null {
  const at = name.indexOf(SEPARATOR);
  if (at <= 0) return null;
  return { alias: name.slice(0, at), tool: name.slice(at + SEPARATOR.length) };
}

/**
 * A tool as heel lists it. An upstream (passthrough) tool's `outputSchema` is
 * dropped: heel doesn't know its results fit it, and a denied or pending
 * answer isn't shaped like its output. A built-in tool's is kept: heel
 * writes it, loose enough that every result fits, and heel's
 * own answers are error results, which clients don't check against it.
 */
export function listedTool(tool: Tool, name: string, keepOutputSchema = false): Tool {
  const { outputSchema, ...rest } = tool;
  return {
    ...rest,
    name,
    inputSchema: withReason(tool.inputSchema),
    ...(keepOutputSchema && outputSchema !== undefined && { outputSchema }),
  };
}

/**
 * The optional argument every listed account tool gains: the agent's reason,
 * shown to the approver. The name is heel's own, so
 * it's taken out of the arguments before anything else sees them.
 */
export const REASON_ARG = "heel_reason";

/** Reasons longer than this are cut, so one argument can't fill the approval page. */
export const REASON_MAX_CHARS = 500;

const REASON_PROPERTY = {
  type: "string",
  description:
    "Optional. One plain sentence on why you're making this call. If the call needs approval, " +
    "heel shows it to the person deciding, next to what the call actually does. It never " +
    "changes whether the call runs.",
} as const;

/** Pure: an input schema with `heel_reason` added to its properties. */
export function withReason(schema: Tool["inputSchema"]): Tool["inputSchema"] {
  return { ...schema, properties: { ...(schema.properties ?? {}), [REASON_ARG]: REASON_PROPERTY } };
}

/**
 * Pure: a call's arguments without `heel_reason`, and the reason itself when
 * it's a non-blank string (trimmed and capped). Anything else under that name
 * is dropped, never forwarded.
 */
export function takeReason(args: Record<string, unknown>): {
  args: Record<string, unknown>;
  reason: string | undefined;
} {
  if (!Object.hasOwn(args, REASON_ARG)) return { args, reason: undefined };
  const { [REASON_ARG]: raw, ...rest } = args;
  return { args: rest, reason: cleanReason(raw) };
}

/**
 * Pure: an agent's reason as heel shows it, from any surface (MCP's
 * `heel_reason`, the HTTP proxy's `Heel-Reason` header, `heel run --reason`):
 * trimmed and capped, or undefined when blank or not text.
 */
export function cleanReason(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (text === "") return undefined;
  return text.slice(0, REASON_MAX_CHARS);
}
