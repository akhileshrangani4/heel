import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { HeelDb } from "../store/db.ts";
import { markProposalApplied, markProposalRejected, type ProposalRow } from "../store/proposals.ts";
import { recordProposalChange } from "../store/rule-changes.ts";
import type { Failure } from "../util/result.ts";
import type { ProposalPreview } from "./preview.ts";

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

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
  /** The connection request approved with it under one passkey, if any. */
  requestId: string | null = null,
): { ok: true } | Failure<"not_waiting" | "changed" | "write_failed"> {
  if (proposal.status !== "pending" || proposal.expiresAt < now) {
    return { ok: false, code: "not_waiting", message: "This proposal is no longer waiting." };
  }
  if (preview.sha !== signedSha) {
    return {
      ok: false,
      code: "changed",
      message:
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
        code: "write_failed",
        message: `heel couldn't write ${file}: ${messageOf(error)}`,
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
  markProposalApplied(db, proposal, preview.workRoots, by, now, requestId);
  return { ok: true };
}

/** Rejecting only tightens, so it needs no passkey. */
export function rejectProposal(db: HeelDb, proposal: ProposalRow, by: string, now: Date): boolean {
  if (proposal.status !== "pending") return false;
  markProposalRejected(db, proposal, by, now);
  return true;
}
