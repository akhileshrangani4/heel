import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { RulesPaths } from "../config/rules.ts";
import { lineDiff } from "../drafting/draft.ts";
import type { HeelDb } from "./db.ts";
import { newId } from "./ids.ts";
import { agents, users } from "./schema/org.ts";
import { ruleProposals } from "./schema/proposals.ts";
import { ruleChanges, ruleFileSnapshots } from "./schema/rules.ts";

/**
 * The history of the rules files. A change heel makes from a
 * proposal is recorded with who proposed it and who added it. Any other
 * change (an editor, git, a script) is noticed on the next reload, by
 * comparing each file with what heel last saw, and recorded as made outside
 * heel. Either way the record keeps the change as a line diff.
 */

/** Diffs past this are cut, so one huge paste can't swell the database. */
const MAX_DIFF_CHARS = 64 * 1024;

function capped(diff: string): string {
  if (diff.length <= MAX_DIFF_CHARS) return diff;
  return `${diff.slice(0, MAX_DIFF_CHARS)}\n... (cut: the change is longer than heel keeps)`;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Every rules file heel loads, as a path relative to its home, with whose it is. */
function rulesFiles(paths: RulesPaths): { path: string; file: string; owner: string | null }[] {
  const files = [{ path: paths.orgFile, owner: null as string | null }];
  if (existsSync(paths.ownersDir)) {
    for (const name of readdirSync(paths.ownersDir).sort()) {
      if (name.endsWith(".yaml")) {
        files.push({ path: join(paths.ownersDir, name), owner: name.slice(0, -".yaml".length) });
      }
    }
  }
  return files.map((f) => ({ ...f, file: relative(paths.home, f.path) }));
}

/** Whose rules file it is: null for the org file, which has no owner name. */
function userIdOf(db: HeelDb, orgId: string, name: string | null | undefined): string | null {
  if (name === null || name === undefined) return null;
  return (
    db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.name, name)))
      .get()?.id ?? null
  );
}

function saveSnapshot(db: HeelDb, file: string, text: string, now: Date): void {
  db.insert(ruleFileSnapshots)
    .values({ file, text, seenAt: now })
    .onConflictDoUpdate({ target: ruleFileSnapshots.file, set: { text, seenAt: now } })
    .run();
}

/**
 * Compares every rules file with what heel last saw, recording each that
 * changed outside heel. The first time heel sees a file it only remembers it.
 * Called at start and after each reload.
 */
export function noticeRuleFiles(db: HeelDb, orgId: string, paths: RulesPaths, now: Date): void {
  const seen = new Set<string>();
  for (const { path, file, owner } of rulesFiles(paths)) {
    seen.add(file);
    const text = readText(path);
    const last = db.select().from(ruleFileSnapshots).where(eq(ruleFileSnapshots.file, file)).get();
    if (text === null) continue;
    if (last !== undefined && last.text !== text) {
      db.insert(ruleChanges)
        .values({
          id: newId("ruleChange"),
          orgId,
          userId: userIdOf(db, orgId, owner),
          file,
          at: now,
          source: "outside",
          diff: capped(lineDiff(last.text, text)),
        })
        .run();
    }
    if (last?.text !== text) saveSnapshot(db, file, text, now);
  }
  // A file that's gone: recorded as emptied, once.
  for (const snapshot of db.select().from(ruleFileSnapshots).all()) {
    if (seen.has(snapshot.file) || snapshot.text === "") continue;
    const name = /^rules\/(.+)\.yaml$/.exec(snapshot.file)?.[1];
    db.insert(ruleChanges)
      .values({
        id: newId("ruleChange"),
        orgId,
        userId: userIdOf(db, orgId, name),
        file: snapshot.file,
        at: now,
        source: "outside",
        diff: capped(lineDiff(snapshot.text, "")),
      })
      .run();
    saveSnapshot(db, snapshot.file, "", now);
  }
}

/**
 * Records a change heel made from a proposal, and remembers the new text, so
 * the reload that follows doesn't count it again as made outside heel.
 * Called just before heel writes the file.
 */
export function recordProposalChange(
  db: HeelDb,
  change: {
    orgId: string;
    userId: string;
    file: string;
    before: string;
    after: string;
    proposalId: string;
    decidedBy: string;
    now: Date;
  },
): void {
  db.insert(ruleChanges)
    .values({
      id: newId("ruleChange"),
      orgId: change.orgId,
      userId: change.userId,
      file: change.file,
      at: change.now,
      source: "proposal",
      proposalId: change.proposalId,
      decidedBy: change.decidedBy,
      diff: capped(lineDiff(change.before, change.after)),
    })
    .run();
  saveSnapshot(db, change.file, change.after, change.now);
}

/** Records a change made in the web app's rules editor, and remembers the new text. */
export function recordWebChange(
  db: HeelDb,
  change: { orgId: string; userId: string; file: string; before: string; after: string; now: Date },
): void {
  db.insert(ruleChanges)
    .values({
      id: newId("ruleChange"),
      orgId: change.orgId,
      userId: change.userId,
      file: change.file,
      at: change.now,
      source: "web",
      decidedBy: change.userId,
      diff: capped(lineDiff(change.before, change.after)),
    })
    .run();
  saveSnapshot(db, change.file, change.after, change.now);
}

export interface RuleChangeView {
  id: string;
  file: string;
  at: Date;
  source: "proposal" | "outside" | "web";
  /** For a proposal: the agent it was for, and whether heel drafted it. */
  agent: string | null;
  origin: "agent" | "heel" | null;
  proposalId: string | null;
  /** The connection request added with the proposal under one passkey, if any. */
  requestId: string | null;
  decidedBy: string | null;
  diff: string;
}

function changesBy(userIds: readonly string[] | null): SQL | undefined {
  if (userIds === null) return undefined;
  if (userIds.length === 0) return isNull(ruleChanges.id);
  return inArray(ruleChanges.userId, [...userIds]);
}

/**
 * Changes to these people's files, newest first; `null` for everyone's and
 * the org file (admins).
 */
export function listRuleChanges(
  db: HeelDb,
  orgId: string,
  userIds: readonly string[] | null,
  limit = 100,
): RuleChangeView[] {
  const whose = changesBy(userIds);
  const rows = db
    .select({
      id: ruleChanges.id,
      file: ruleChanges.file,
      at: ruleChanges.at,
      source: ruleChanges.source,
      proposalId: ruleChanges.proposalId,
      decidedBy: users.name,
      agent: agents.name,
      origin: ruleProposals.origin,
      requestId: ruleProposals.requestId,
      diff: ruleChanges.diff,
    })
    .from(ruleChanges)
    .leftJoin(users, eq(users.id, ruleChanges.decidedBy))
    .leftJoin(ruleProposals, eq(ruleProposals.id, ruleChanges.proposalId))
    .leftJoin(agents, eq(agents.id, ruleProposals.agentId))
    .where(and(eq(ruleChanges.orgId, orgId), whose))
    .orderBy(desc(ruleChanges.at), desc(ruleChanges.id))
    .limit(limit)
    .all();
  return rows.map((row) => ({
    ...row,
    agent: row.agent ?? null,
    origin: row.origin ?? null,
    requestId: row.requestId ?? null,
    decidedBy: row.decidedBy ?? null,
  }));
}
