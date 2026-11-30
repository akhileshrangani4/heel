import { accessSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  AgentError,
  type AgentSummary,
  checkWorkRootsFree,
  createAgent,
  findAgentByName,
  liveAgent,
  replaceAgentToken,
  saveWorkRoots,
} from "../store/agents.ts";
import type { HeelDb, HeelQuery } from "../store/db.ts";
import { type RenamedAgent, renameAgentRow } from "../store/rename-agent.ts";
import { pathKey } from "../util/canonical-path.ts";
import { generateAgentToken, hashAgentToken } from "./agent-tokens.ts";
import { cantOpenReason, isAccessError, OPEN_DIRECTORY } from "./heel-user.ts";
import {
  EXACT_SYSTEM_DIRS,
  overlaps,
  realOrSelf,
  SYSTEM_TREES,
  within,
} from "./work-root-paths.ts";

/**
 * Agent lifecycle behind `heel agent add|rotate|rename|workdir`: the checks on names
 * and paths, and the tokens. src/store/agents.ts stores them, and revokes and
 * lists agents. Every change takes effect on the next call, because
 * authentication reads the store on every request.
 */

/** Agent names appear in rules (`agent: inbox-bot`) and audit rows. */
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidAgentName(name: string): boolean {
  return AGENT_NAME.test(name);
}

export interface IssuedAgent {
  agentId: string;
  name: string;
  /** Shown once; heel stores only its hash. */
  token: string;
  /** ISO time the token stops working, or null for a token that never expires. */
  expiresAt: string | null;
}

/** The id of the agent with this name, revoked or not; pausing a revoked agent is harmless. */
export function agentIdByName(db: HeelDb, orgId: string, name: string): string {
  const agent = findAgentByName(db, orgId, name);
  if (agent === null) throw new AgentError("not_found", `no agent named "${name}"`);
  return agent.id;
}

/** How long a new agent token lasts unless the operator says otherwise. */
export const DEFAULT_TOKEN_DAYS = 90;
/** heel warns this long before a token expires. */
export const TOKEN_WARNING_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Pure: when a token issued `now` expires. `days` null means never, which the
 * operator has to ask for (`--expires never`); undefined means the default.
 */
export function tokenExpiry(now: Date, days: number | null | undefined): Date | null {
  if (days === null) return null;
  const length = days ?? DEFAULT_TOKEN_DAYS;
  return new Date(now.getTime() + length * DAY_MS);
}

export const NAME_FORM =
  "agent names are 1–64 characters of letters, digits, '.', '_' or '-', starting with a letter or digit";

export function addAgent(
  db: HeelDb,
  input: { orgId: string; ownerId: string; name: string; expiresInDays?: number | null },
  now: Date,
): IssuedAgent {
  if (!isValidAgentName(input.name)) throw new AgentError("invalid_name", NAME_FORM);
  const expiresAt = tokenExpiry(now, input.expiresInDays);
  const token = generateAgentToken();
  const created = createAgent(
    db,
    { orgId: input.orgId, ownerId: input.ownerId, name: input.name },
    { tokenHash: hashAgentToken(token), kind: "static", expiresAt },
    now,
  );
  if (!created.ok) throw new AgentError(created.code, created.message);
  const { agentId } = created;
  return { agentId, name: input.name, token, expiresAt: expiresAt?.toISOString() ?? null };
}

export function rotateAgentToken(
  db: HeelDb,
  orgId: string,
  name: string,
  now: Date,
  expiresInDays?: number | null,
): IssuedAgent {
  const expiresAt = tokenExpiry(now, expiresInDays);
  const token = generateAgentToken();
  const replaced = replaceAgentToken(
    db,
    orgId,
    name,
    { tokenHash: hashAgentToken(token), kind: "static", expiresAt },
    now,
  );
  if (!replaced.ok) throw new AgentError(replaced.code, replaced.message);
  const { agent } = replaced;
  return {
    agentId: agent.id,
    name: agent.name,
    token,
    expiresAt: expiresAt?.toISOString() ?? null,
  };
}

/**
 * `heel agent rename`: the agent keeps its id, so its tokens, grants,
 * workdirs and history carry over. The new name gets the same check as
 * `heel agent add`, and the old one stays reserved for this agent.
 */
export function renameAgent(
  db: HeelDb,
  input: { orgId: string; from: string; to: string },
  now: Date,
): RenamedAgent {
  if (!isValidAgentName(input.to)) return { ok: false, code: "invalid_name", message: NAME_FORM };
  return renameAgentRow(db, input, now);
}

/**
 * Sets the directories an agent's `heel run` may use. An empty list
 * means the agent can't run commands at all. Each root:
 *
 * - must exist, and is stored resolved (symlinks followed), so a later swap
 *   of the path is caught when a command runs;
 * - can't be `/`, `/var`, `/home` or `/tmp` themselves, or sit inside a
 *   system directory (`/usr`, `/etc`, `/proc`, ...);
 * - can't overlap heel's own state (`protectedPaths`, e.g. its home) or a
 *   root of another owner's agent, since the root is writable in the sandbox.
 *
 * A root and its parents must not be writable by the agent's own OS user,
 * or it could rename them between heel's check and the sandbox's mount.
 */
export function setWorkRoots(
  db: HeelDb,
  orgId: string,
  name: string,
  roots: readonly string[],
  protectedPaths: readonly string[] = [],
): { name: string; workRoots: string[] } {
  const workRoots = usableWorkRoots(roots, protectedPaths);
  saveWorkRoots(db, orgId, name, workRoots);
  return { name, workRoots };
}

/**
 * The checks `setWorkRoots` makes, without saving anything: the roots as
 * they would be stored, or an AgentError saying which one can't be used and
 * why. A proposal's preview uses it to show its owner the outcome first.
 */
export function checkedWorkRoots(
  db: HeelQuery,
  orgId: string,
  name: string,
  roots: readonly string[],
  protectedPaths: readonly string[] = [],
): { agentId: string; workRoots: string[] } {
  const workRoots = usableWorkRoots(roots, protectedPaths);
  const free = checkWorkRootsFree(db, orgId, name, workRoots);
  if (!free.ok) throw new AgentError(free.code, free.message);
  return { agentId: free.agentId, workRoots };
}

/**
 * Each root as heel stores it, resolved; throws an AgentError for one that
 * doesn't exist, heel's user can't open, is or sits in a system directory,
 * or overlaps heel's files.
 */
function usableWorkRoots(roots: readonly string[], protectedPaths: readonly string[]): string[] {
  const guarded = protectedPaths.map((p) => realOrSelf(p));
  return roots.map((root) => {
    const refuse = (why: string) =>
      new AgentError("invalid_name", `not a usable work root: ${root} (${why})`);
    if (!isAbsolute(root) || resolve(root) !== root.replace(/(.)\/$/, "$1")) {
      throw refuse("an absolute, normalized path");
    }
    let real: string;
    try {
      // In the disk's own case: on a Mac `/Users/X` is `/Users/x`, and heel's checks compare strings.
      real = realpathSync.native(resolve(root));
      accessSync(real, OPEN_DIRECTORY);
    } catch (error) {
      // A folder heel's user can't open (on a Mac, `~/Documents` under its own user) does exist.
      if (isAccessError(error)) throw refuse(cantOpenReason());
      throw refuse("it doesn't exist");
    }
    if (EXACT_SYSTEM_DIRS.has(real) || SYSTEM_TREES.some((dir) => within(real, dir))) {
      throw refuse("a system directory");
    }
    // Folded too on macOS, for state that doesn't exist yet and so kept the case heel.yaml gave it.
    const key = pathKey(real, process.platform);
    if (guarded.some((p) => overlaps(key, pathKey(p, process.platform)))) {
      throw refuse("it overlaps heel's own files");
    }
    return real;
  });
}

/** `heel agent workdir <name>`: the agent's work roots, as stored (resolved). */
export function workRootsByName(
  db: HeelDb,
  orgId: string,
  name: string,
): { name: string; workRoots: string[] } {
  const live = liveAgent(db, orgId, name);
  if (!live.ok) throw new AgentError(live.code, live.message);
  return { name, workRoots: live.agent.workRoots };
}

/**
 * Pure: live agents whose token expires within TOKEN_WARNING_DAYS of `now`,
 * or already has, soonest first. heel warns about these at startup and in
 * the agent's own tool results, so a token isn't a surprise when it stops.
 */
export function expiringTokens(
  agents: readonly AgentSummary[],
  now: Date,
): { name: string; expiresAt: Date }[] {
  const horizon = now.getTime() + TOKEN_WARNING_DAYS * DAY_MS;
  return agents
    .filter((a) => a.revokedAt === null && a.tokenExpiresAt !== null)
    .map((a) => ({ name: a.name, expiresAt: a.tokenExpiresAt as Date }))
    .filter((a) => a.expiresAt.getTime() <= horizon)
    .sort((x, y) => x.expiresAt.getTime() - y.expiresAt.getTime());
}
