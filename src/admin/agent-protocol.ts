import { z } from "zod";

/** `heel agent`'s admin requests, part of protocol.ts's `AdminRequestSchema`. */

const agentName = z.string().min(1).max(64);

export const AGENT_REQUESTS = [
  z.strictObject({
    method: z.literal("agent.add"),
    params: z.strictObject({
      name: agentName,
      /** The owning user's name; a single-user install defaults to its owner. */
      owner: z.string().min(1).optional(),
      /** Days until the token expires; null never; omitted, the default (90). */
      expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
    }),
  }),
  z.strictObject({
    /**
     * `heel agent workdir <name> <dir>...` (or `--clear`): the directories
     * `heel run` may work in. Replaces the list; an empty one clears it.
     */
    method: z.literal("agent.workdirs"),
    params: z.strictObject({
      name: agentName,
      workRoots: z.array(z.string().min(1).max(4_096)).max(32),
    }),
  }),
  z.strictObject({
    /** `heel agent workdir <name>`: the agent's directories, without changing them. */
    method: z.literal("agent.workdirs.list"),
    params: z.strictObject({ name: agentName }),
  }),
  z.strictObject({
    method: z.literal("agent.rotate"),
    params: z.strictObject({
      name: agentName,
      expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
    }),
  }),
  z.strictObject({
    method: z.literal("agent.revoke"),
    params: z.strictObject({ name: agentName }),
  }),
  z.strictObject({
    method: z.literal("agent.rename"),
    params: z.strictObject({ name: agentName, to: agentName }),
  }),
  z.strictObject({ method: z.literal("agent.list") }),
  z.strictObject({
    /**
     * Which agent a static token belongs to, by its SHA-256, revoked or not:
     * `heel agent rotate|revoke` asks before removing the token in Claude Code's settings.
     */
    method: z.literal("agent.tokenOwner"),
    params: z.strictObject({ tokenHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  }),
] as const;
