import { z } from "zod";
import { parseJson } from "../definitions/decode.ts";
import { hashAgentToken } from "../gateway/agent-tokens.ts";
import type { Failure } from "../util/result.ts";
import { addedText, forgotText, rotatedText } from "./agent-output.ts";
import { clearHeelRunEnv, settingsToken } from "./claude-settings.ts";
import { type ClientResult, connectClient, isAgentClient } from "./clients.ts";
import type { CliIo } from "./common.ts";
import { done, hint, paint } from "./style.ts";

/**
 * `heel agent add`, `rotate` and `revoke` in two halves. heel's side talks
 * to the admin socket and says what changed, as an `AgentHandoff`. The
 * person's side finishes: it adds heel to their app (`--client`), sets or
 * clears heel run's token in their Claude Code settings, and prints it all.
 *
 * Usually one process does both. When heel runs as its own user, heel's
 * side runs as that user (`--json`) and hands this back over a pipe, so the
 * person's own process writes their files: heel's user and root never touch
 * anything in the person's home.
 */

export type AgentChange = "add" | "rotate" | "revoke";

export function isAgentChange(value: string | undefined): value is AgentChange {
  return value === "add" || value === "rotate" || value === "revoke";
}

export const AgentHandoff = z.object({
  name: z.string(),
  /** The new token, for add and rotate; null for revoke. */
  token: z.string().nullable(),
  expiresAt: z.string().nullable(),
  mcpUrl: z.string(),
  runUrl: z.string(),
  /** The agent whose token has the hash the caller passed: the one its Claude Code settings hold. */
  heldBy: z.string().nullable(),
  /** Which heel changed, as `changedHeel` says it. */
  heel: z.string(),
});
export type AgentHandoff = z.infer<typeof AgentHandoff>;

/** The hash of the HEEL_TOKEN in Claude Code's settings, or null when there's none (or no file). */
export function heldTokenHash(settingsPath: string | undefined): string | null {
  if (settingsPath === undefined) return null;
  const token = settingsToken(settingsPath);
  if (token === null) return null;
  return hashAgentToken(token);
}

/** What heel's side printed with `--json`, read back; add and rotate must carry a token. */
export function parseHandoff(
  change: AgentChange,
  stdout: string,
): { ok: true; handoff: AgentHandoff } | Failure<"unreadable"> {
  const json = parseJson(stdout);
  const parsed = AgentHandoff.safeParse(json.ok && json.parsed);
  if (!parsed.success || (change !== "revoke" && parsed.data.token === null)) {
    return { ok: false, code: "unreadable", message: "heel's answer wasn't an agent's JSON" };
  }
  return { ok: true, handoff: parsed.data };
}

/** Claude Code's settings for this person; never as root, which would follow their links. */
export function ownSettings(io: CliIo): string | undefined {
  if (io.host?.uid === 0) return undefined;
  return io.claudeSettings;
}

/** `--client`: adds heel to that app, or null without the flag. */
function clientStep(
  io: CliIo,
  handoff: AgentHandoff,
  client: string | undefined,
  replace: boolean,
): Promise<ClientResult> | null {
  if (client === undefined || !isAgentClient(client) || handoff.token === null) return null;
  return connectClient(client, handoff, handoff.token, handoff.name, {
    paint: paint(io.color === true),
    exec: io.exec,
    replace,
    settingsPath: ownSettings(io),
    heldBy: handoff.heldBy,
  });
}

/**
 * After `rotate` (unless the new token went into Claude Code's settings) or
 * `revoke`: when those settings hold this agent's old token, heel run's two
 * variables come out, so they never point at a dead token.
 */
function forgetOldToken(io: CliIo, handoff: AgentHandoff, why: string): string {
  const path = ownSettings(io);
  if (path === undefined || handoff.heldBy !== handoff.name) return "";
  return forgotText(paint(io.color === true), handoff.name, why, clearHeelRunEnv(path));
}

/** The person's side: their app and settings, then what to print. */
export async function finishAgent(
  io: CliIo,
  change: AgentChange,
  handoff: AgentHandoff,
  client: string | undefined,
): Promise<string> {
  const p = paint(io.color === true);
  const on = `${hint(p, "On", handoff.heel)}\n`;
  if (change === "revoke") {
    const revoked = done(p, `Revoked agent "${handoff.name}". Its next call is refused.`);
    return `${revoked}\n${on}${forgetOldToken(io, handoff, "its revoked token")}`;
  }
  const issued = { name: handoff.name, token: handoff.token ?? "", expiresAt: handoff.expiresAt };
  const result = await clientStep(io, handoff, client, change === "rotate");
  if (change === "add") return addedText(p, issued, handoff.mcpUrl, result) + on;
  let forgot = "";
  if (result?.runEnvSet !== true) forgot = forgetOldToken(io, handoff, "its old token");
  return rotatedText(p, issued, result) + forgot + on;
}
