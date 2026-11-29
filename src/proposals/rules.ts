import { isAbsolute, resolve } from "node:path";
import { and, desc, eq, lt } from "drizzle-orm";
import { parseDocument } from "yaml";
import { z } from "zod";
import { compileRulesText } from "../config/rules.ts";
import { YamlValidationError } from "../config/yaml.ts";
import { Rule } from "../core/rules/schema.ts";
import type { HeelDb } from "../store/db.ts";
import { newId } from "../store/ids.ts";
import { agents, users } from "../store/schema/org.ts";
import {
  type ProposedHide,
  type ProposedRule,
  type ProposedWorkdir,
  ruleProposals,
} from "../store/schema/proposals.ts";

/**
 * Rule proposals. An agent proposes rules to add to
 * its owner's rules file; the owner applies them with a passkey on the
 * approval page. The agent never writes the file and never sees it:
 *
 * - It sends rule objects, not YAML. heel writes the YAML, so the agent can't
 *   add comments, anchors or layout to a file its owner trusts.
 * - A proposal is checked on its own. Nothing about the owner's file (rule
 *   names, errors that would quote it) goes back to the agent.
 * - The target file comes from the agent's owner, never from an argument.
 * - Proposed rules go first in the file, so a call they match is decided by
 *   them. The approval page says which existing rules they come before.
 * - Proposed hide entries go at the end of the file's `hide:` list. A hide
 *   entry only takes more away from agents, never gives them anything.
 * - Proposed workdirs are directories the proposing agent's own `heel run`
 *   may work in, added to the ones it has. The agent learns only whether a
 *   path is absolute: whether it exists, or overlaps heel or another owner,
 *   is shown to the owner on the approval page, never to the agent.
 *
 * Rows are never changed once decided, so they are the change history too.
 */

/** How long a proposal waits for its owner. */
export const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_PROPOSED_RULES = 20;
export const MAX_PROPOSED_HIDE = 20;
export const MAX_PROPOSED_WORKDIRS = 10;
const MAX_PROPOSAL_BYTES = 32 * 1024;
const MAX_WHY_CHARS = 200;
const MAX_REASON_CHARS = 500;

/**
 * Every proposed line says why, in the agent's words: the owner
 * reads it next to the rule, and it's written above the rule in the file.
 */
const WHY_MISSING = "say in one plain sentence why your owner should add this";
const WHY = z
  .string({ error: WHY_MISSING })
  .max(2_000)
  .refine((text) => text.trim() !== "", { message: WHY_MISSING });

/** What `heel_propose_rules` takes: rules, hide entries, or both. */
export const ProposeRulesInput = z
  .strictObject({
    rules: z
      .array(
        z.strictObject({
          rule: z.record(z.string(), z.unknown()),
          why: WHY,
        }),
      )
      .max(MAX_PROPOSED_RULES)
      .default([]),
    hide: z
      .array(
        z.strictObject({
          entry: z.record(z.string(), z.unknown()),
          why: WHY,
        }),
      )
      .max(MAX_PROPOSED_HIDE)
      .default([]),
    workdirs: z
      .array(
        z.strictObject({
          path: z.string().min(1).max(1_024),
          why: WHY,
        }),
      )
      .max(MAX_PROPOSED_WORKDIRS)
      .default([]),
    reason: z.string().max(4_000).optional(),
  })
  .refine((input) => input.rules.length + input.hide.length + input.workdirs.length > 0, {
    message: "propose at least one rule, hide entry or workdir",
  });
/** What callers pass; `rules`, `hide` and `workdirs` may be left out. */
export type ProposeRulesInput = z.input<typeof ProposeRulesInput>;

export type ProposeOutcome =
  | { ok: true; proposalId: string; expiresAt: Date }
  | { ok: false; problems: string[] };

/** One line of the agent's text, with no line breaks or control characters, capped. */
function oneLine(text: string | undefined, max: number): string | null {
  if (text === undefined) return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes.
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
  return flat === "" ? null : flat.slice(0, max);
}

/** The proposal as a rules file of its own, which is how heel checks it. */
function proposalText(rules: readonly ProposedRule[], hide: readonly ProposedHide[]): string {
  const doc = parseDocument("rules: []\n");
  doc.set(
    "rules",
    rules.map((r) => r.rule),
  );
  if (hide.length > 0)
    doc.set(
      "hide",
      hide.map((h) => h.entry),
    );
  return doc.toString();
}

/**
 * Checks a proposal on its own and stores it, replacing the agent's earlier
 * pending one. Problems name only the proposal (`rules.0.match...`), never
 * the owner's file.
 */
export function proposeRules(
  db: HeelDb,
  who: { orgId: string; ownerId: string; agentId: string },
  input: ProposeRulesInput,
  now: Date,
  /**
   * `heel` for a rule heel drafted from the owner's decisions, with
   * the hash of the rule it goes before. Agents' rules always go first.
   */
  origin: { by: "agent" } | { by: "heel"; before: string } = { by: "agent" },
): ProposeOutcome {
  const rules: ProposedRule[] = (input.rules ?? []).map((r) => ({
    rule: JSON.parse(JSON.stringify(r.rule)) as Record<string, unknown>,
    why: oneLine(r.why, MAX_WHY_CHARS),
    ...(origin.by === "heel" ? { before: origin.before } : {}),
  }));
  const hide: ProposedHide[] = (input.hide ?? []).map((h) => ({
    entry: JSON.parse(JSON.stringify(h.entry)) as Record<string, unknown>,
    why: oneLine(h.why, MAX_WHY_CHARS),
  }));
  const workdirs: ProposedWorkdir[] = (input.workdirs ?? []).map((w) => ({
    path: w.path,
    why: oneLine(w.why, MAX_WHY_CHARS),
  }));
  if (Buffer.byteLength(JSON.stringify([rules, hide, workdirs])) > MAX_PROPOSAL_BYTES) {
    return { ok: false, problems: [`the proposal is larger than ${MAX_PROPOSAL_BYTES} bytes`] };
  }
  const problems: string[] = [];
  // Only the path's form is checked here; the rest is for the owner's eyes (see above).
  workdirs.forEach((w, i) => {
    if (!isAbsolute(w.path) || resolve(w.path) !== w.path.replace(/(.)[\\/]$/, "$1")) {
      problems.push(`workdirs.${i}: an absolute, normalized path, such as /home/me/project`);
    }
  });
  rules.forEach((r, i) => {
    if (!Rule.safeParse(r.rule).success) return; // compile below says what's wrong
    if (r.rule["watch"] === true) problems.push(`rules.${i}: a proposed rule can't be watch: true`);
  });
  try {
    compileRulesText(proposalText(rules, hide), "proposal", "proposal", "owner");
  } catch (error) {
    if (!(error instanceof YamlValidationError)) throw error;
    problems.push(
      ...error.issues.map((issue) =>
        issue.path === "" ? issue.message : `${issue.path}: ${issue.message}`,
      ),
    );
  }
  if (problems.length > 0) return { ok: false, problems };

  const id = newId("ruleProposal");
  const expiresAt = new Date(now.getTime() + PROPOSAL_TTL_MS);
  db.transaction((tx) => {
    // An agent's new proposal replaces its pending one. heel's suggestions stand on their own:
    // they neither replace an agent's proposal nor each other.
    if (origin.by === "agent") {
      tx.update(ruleProposals)
        .set({ status: "superseded", decidedAt: now })
        .where(
          and(
            eq(ruleProposals.agentId, who.agentId),
            eq(ruleProposals.origin, "agent"),
            eq(ruleProposals.status, "pending"),
          ),
        )
        .run();
    }
    tx.insert(ruleProposals)
      .values({
        id,
        orgId: who.orgId,
        ownerId: who.ownerId,
        agentId: who.agentId,
        rules,
        hide,
        workdirs,
        reason: oneLine(input.reason, MAX_REASON_CHARS),
        origin: origin.by,
        status: "pending",
        createdAt: now,
        expiresAt,
      })
      .run();
  });
  return { ok: true, proposalId: id, expiresAt };
}

export type ProposalRow = typeof ruleProposals.$inferSelect;

/** Marks pending proposals past their time as expired. */
export function expireProposals(db: HeelDb, now: Date): void {
  db.update(ruleProposals)
    .set({ status: "expired", decidedAt: now })
    .where(and(eq(ruleProposals.status, "pending"), lt(ruleProposals.expiresAt, now)))
    .run();
}

/** An owner's pending proposals, newest first. */
export function pendingProposals(db: HeelDb, ownerId: string, now: Date): ProposalRow[] {
  expireProposals(db, now);
  return db
    .select()
    .from(ruleProposals)
    .where(and(eq(ruleProposals.ownerId, ownerId), eq(ruleProposals.status, "pending")))
    .orderBy(desc(ruleProposals.createdAt))
    .all();
}

/** A pending proposal with its agent's and owner's names, for `heel status` and `heel tui`. */
export interface PendingProposal {
  row: ProposalRow;
  agentName: string;
  ownerName: string;
}

/** Every pending proposal in the org, newest first. */
export function orgPendingProposals(db: HeelDb, orgId: string, now: Date): PendingProposal[] {
  expireProposals(db, now);
  return db
    .select({ row: ruleProposals, agentName: agents.name, ownerName: users.name })
    .from(ruleProposals)
    .innerJoin(agents, eq(agents.id, ruleProposals.agentId))
    .innerJoin(users, eq(users.id, ruleProposals.ownerId))
    .where(and(eq(ruleProposals.orgId, orgId), eq(ruleProposals.status, "pending")))
    .orderBy(desc(ruleProposals.createdAt))
    .all();
}

export function findProposal(db: HeelDb, orgId: string, id: string): ProposalRow | null {
  return (
    db
      .select()
      .from(ruleProposals)
      .where(and(eq(ruleProposals.orgId, orgId), eq(ruleProposals.id, id)))
      .get() ?? null
  );
}
