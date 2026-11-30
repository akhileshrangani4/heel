import { z } from "zod";
import { isValidAgentName, NAME_FORM } from "../gateway/agents.ts";
import { agentNameTaken, nameTakenMessage } from "../store/agent-names.ts";
import { expireRequests } from "../store/agent-requests.ts";
import { type AddedRequest, addRequest } from "../store/agent-requests-add.ts";
import type { HeelDb } from "../store/db.ts";
import { newId } from "../store/ids.ts";
import type { Failure } from "../util/result.ts";
import {
  MAX_PENDING_PER_AGENT,
  MAX_PER_HOUR,
  MAX_WHY_CHARS,
  oneLine,
  REQUEST_TTL_MS,
} from "./connection.ts";

/**
 * Rename requests: an agent asks its owner for a new name, such as its
 * machine's. Unlike an owner's rename (docs/adr/0009), the agent picks the
 * name, and rules match agents by name, so the owner approves it with a
 * passkey after seeing which rules stop and start naming it.
 *
 * - Asking changes nothing. The agent keeps its name until the owner approves.
 * - A name that isn't valid, is the agent's own, or is taken (by any agent,
 *   revoked, or renamed away from, I-76) is refused at once, and checked again
 *   when the owner confirms.
 * - The same limits as connection requests, and one rename waits at a time:
 *   asking again replaces it.
 */

/** What `heel_request_rename` takes. */
export const RequestRenameInput = z.strictObject({
  name: z.string().max(64),
  why: z.string().max(2_000).optional(),
});
export type RequestRenameInput = z.input<typeof RequestRenameInput>;

export type NameRefusal = "invalid_name" | "same_name" | "name_taken";

/**
 * Why `to` can't be the agent's new name, or null when it can. The agent may
 * take back a name it had itself, as an owner's rename may.
 */
export function newNameProblem(
  db: HeelDb,
  orgId: string,
  agentId: string,
  from: string,
  to: string,
): Failure<NameRefusal> | null {
  if (!isValidAgentName(to)) return { ok: false, code: "invalid_name", message: NAME_FORM };
  if (to === from) {
    return { ok: false, code: "same_name", message: `"${from}" is already your name` };
  }
  if (agentNameTaken(db, orgId, to, agentId)) {
    return { ok: false, code: "name_taken", message: nameTakenMessage(to) };
  }
  return null;
}

/**
 * Stores a rename request for the agent's owner, or says at once why the
 * name can't be had. An earlier waiting rename from the agent is replaced.
 */
export function requestRename(
  db: HeelDb,
  who: { orgId: string; ownerId: string; agentId: string; agentName: string },
  input: z.output<typeof RequestRenameInput>,
  now: Date,
): AddedRequest | Failure<NameRefusal> {
  const problem = newNameProblem(db, who.orgId, who.agentId, who.agentName, input.name);
  if (problem !== null) return problem;
  expireRequests(db, now);
  return addRequest(
    db,
    {
      id: newId("agentRequest"),
      kind: "rename",
      orgId: who.orgId,
      ownerId: who.ownerId,
      agentId: who.agentId,
      details: { from: who.agentName, to: input.name },
      why: oneLine(input.why, MAX_WHY_CHARS),
      expiresAt: new Date(now.getTime() + REQUEST_TTL_MS),
    },
    { pending: MAX_PENDING_PER_AGENT, perHour: MAX_PER_HOUR },
    now,
  );
}
