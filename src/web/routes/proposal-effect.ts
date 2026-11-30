import { ownerRulesFile, previewProposal } from "../../proposals/preview.ts";
import { findPerson } from "../../store/people.ts";
import type { ProposalRow } from "../../store/proposals.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { nameOf } from "../http.ts";

/**
 * Where a proposal's rules would go and what adding them would do to the
 * owner's file now. The proposal page and a connection request's page both
 * show and sign this.
 */

/** The owner's rules file, as written and as shown; null when heel can't write it here. */
export function proposalTarget(deps: HumanPlaneDeps, row: ProposalRow) {
  const files = deps.ruleFiles;
  if (files === undefined) return null;
  const owner = findPerson(deps.db, deps.orgId, row.ownerId)?.name;
  if (owner === undefined) return null;
  const file = ownerRulesFile(files.paths, owner);
  if (file === null) return null;
  return {
    file,
    home: files.paths.home,
    display: `rules/${owner}.yaml`,
    agent: nameOf(deps, "agent", row.agentId),
  };
}

export type ProposalTarget = NonNullable<ReturnType<typeof proposalTarget>>;

/** The target and the change worked out from the file on disk now. */
export function proposalEffect(deps: HumanPlaneDeps, row: ProposalRow) {
  const where = proposalTarget(deps, row);
  if (where === null) {
    return {
      where,
      effect: {
        ok: false as const,
        code: "file_unusable" as const,
        message: "heel can't write this person's rules file from the approval page.",
      },
    };
  }
  const workdirs = {
    db: deps.db,
    orgId: deps.orgId,
    protectedPaths: [where.home, ...(deps.statePaths ?? [])],
  };
  return {
    where,
    effect: previewProposal(row, where.file, where.display, where.agent, workdirs),
  };
}
