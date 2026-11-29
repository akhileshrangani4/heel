import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { and, eq } from "drizzle-orm";
import type { HeelDb } from "../store/db.ts";
import { recordProposalChange } from "../store/rule-changes.ts";
import { agents } from "../store/schema/org.ts";
import { ruleProposals } from "../store/schema/proposals.ts";
import type { ProposalPreview } from "./preview.ts";
import type { ProposalRow } from "./rules.ts";

/**
 * Writes the previewed file, if it is still what the passkey signed, and
 * marks the proposal applied. It writes the file in place, so its owner,
 * mode and any symlink stay as the person set them up. heel's watcher may
 * see a half-written file for a moment; that load fails and the last good
 * rules keep deciding until the next one, which the caller starts at once.
 */
export function applyProposal(
  db: HeelDb,
  proposal: ProposalRow,
  file: string,
  preview: Extract<ProposalPreview, { ok: true }>,
  signedSha: string,
  by: string,
  now: Date,
  /** The file as the history names it, relative to heel's home; the path when absent. */
  display: string = file,
): { ok: true } | { ok: false; problem: string } {
  if (proposal.status !== "pending" || proposal.expiresAt < now) {
    return { ok: false, problem: "This proposal is no longer waiting." };
  }
  if (preview.sha !== signedSha) {
    return {
      ok: false,
      problem:
        "The rules file or the agent's workdirs changed since you opened this page. Reload it.",
    };
  }
  if (proposal.rules.length > 0 || proposal.hide.length > 0) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, preview.after);
    } catch (error) {
      return {
        ok: false,
        problem: `heel couldn't write ${file}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    // Recorded in the same synchronous step as the write, so the reload it sets off
    // finds nothing new to count as made outside heel.
    recordProposalChange(db, {
      orgId: proposal.orgId,
      userId: proposal.ownerId,
      file: display,
      before: preview.before,
      after: preview.after,
      proposalId: proposal.id,
      decidedBy: by,
      now,
    });
  }
  const workRoots = preview.workRoots;
  db.transaction((tx) => {
    if (workRoots !== null) {
      tx.update(agents).set({ workRoots }).where(eq(agents.id, proposal.agentId)).run();
    }
    tx.update(ruleProposals)
      .set({ status: "applied", decidedBy: by, decidedAt: now })
      .where(eq(ruleProposals.id, proposal.id))
      .run();
  });
  return { ok: true };
}

/** Rejecting only tightens, so it needs no passkey. */
export function rejectProposal(db: HeelDb, proposal: ProposalRow, by: string, now: Date): boolean {
  if (proposal.status !== "pending") return false;
  db.update(ruleProposals)
    .set({ status: "rejected", decidedBy: by, decidedAt: now })
    .where(and(eq(ruleProposals.id, proposal.id), eq(ruleProposals.status, "pending")))
    .run();
  return true;
}
