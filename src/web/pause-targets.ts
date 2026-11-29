import type { Call, PauseScope } from "../core/call.ts";
import { findAgentByName, orgAgents } from "../store/agents.ts";
import type { HeelDb } from "../store/db.ts";
import { accountsWithOwners, agentNameOf, agentOwnerId, findAccount } from "../store/directory.ts";
import {
  ADMIN_SOCKET_ACTOR,
  broadestScope,
  coveringPauses,
  type PauseKey,
  type PauseRow,
} from "../store/pauses.ts";
import { findPersonNamed, userNameById } from "../store/people.ts";
import type { SessionView } from "./sessions.ts";
import type { PauseNotice } from "./ui/layout.ts";

/**
 * Pauses as people see them on the page. The store keys an agent or owner
 * pause by id; the page shows and posts names. This module translates
 * between the two, and decides who may pause or resume what.
 *
 * Who may do what:
 * - an admin may pause and resume anything;
 * - a member may pause their own agents, their own accounts and themselves
 *   (owner scope), and may resume only a pause they made themselves, so a
 *   member can't lift a pause an admin put on their agent.
 */

/** The store key for a pause the page names; null when the name doesn't exist. */
export function pauseKeyByName(
  db: HeelDb,
  orgId: string,
  scope: PauseScope,
  name: string,
): PauseKey | null {
  switch (scope) {
    case "global":
      return { scope, target: "" };
    case "provider":
      if (name === "") return null;
      return { scope, target: name };
    case "account": {
      const account = findAccount(db, orgId, name);
      if (account === null) return null;
      return { scope, target: account.alias };
    }
    case "agent": {
      const agent = findAgentByName(db, orgId, name);
      if (agent === null) return null;
      return { scope, target: agent.id };
    }
    case "owner": {
      const user = findPersonNamed(db, orgId, name);
      if (user === null) return null;
      return { scope, target: user.id };
    }
  }
}

/** The name the page shows for a pause's target; null for a global pause. */
export function pauseTargetName(db: HeelDb, key: PauseKey): string | null {
  switch (key.scope) {
    case "global":
      return null;
    case "account":
    case "provider":
      return key.target;
    case "agent":
      return agentNameOf(db, key.target) ?? key.target;
    case "owner":
      return userNameById(db, key.target) ?? key.target;
  }
}

/** Who paused, as the page shows it: a person's name, or the admin socket. */
export function pausedByName(db: HeelDb, pausedBy: string): string {
  if (pausedBy === ADMIN_SOCKET_ACTOR) return "the admin socket";
  return userNameById(db, pausedBy) ?? pausedBy;
}

/** The broadest pause covering a call, as the banner and approval page show it. */
export function pauseNoticeFor(db: HeelDb, call: Call): PauseNotice | null {
  const rows = coveringPauses(db, {
    orgId: call.orgId,
    agentId: call.agentId,
    ownerId: call.ownerId,
    account: call.account,
    provider: call.provider,
  });
  const scope = broadestScope(rows.map((row) => row.scope));
  const row = rows.find((r) => r.scope === scope);
  if (row === undefined) return null;
  return { scope: row.scope, target: pauseTargetName(db, row), since: row.pausedAt };
}

export function mayPause(db: HeelDb, session: SessionView, key: PauseKey): boolean {
  if (session.role === "admin") return true;
  switch (key.scope) {
    case "global":
    case "provider":
      return false;
    case "owner":
      return key.target === session.userId;
    case "agent":
      return agentOwnerId(db, key.target) === session.userId;
    case "account":
      return findAccount(db, session.orgId, key.target)?.ownerId === session.userId;
  }
}

export function mayResume(db: HeelDb, session: SessionView, row: PauseRow): boolean {
  if (session.role === "admin") return true;
  return row.pausedBy === session.userId && mayPause(db, session, row);
}

/** The agents and accounts this person may pause, by name, for the pause page. */
export function pausableTargets(
  db: HeelDb,
  session: SessionView,
): { agents: string[]; accounts: string[] } {
  const mayPause = (ownerId: string): boolean =>
    session.role === "admin" || ownerId === session.userId;
  const agentRows = orgAgents(db, session.orgId);
  const accountRows = accountsWithOwners(db, session.orgId);
  return {
    agents: agentRows.filter((a) => mayPause(a.ownerId)).map((a) => a.name),
    accounts: accountRows.filter((a) => mayPause(a.ownerId)).map((a) => a.alias),
  };
}
