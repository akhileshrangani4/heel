import type { HardDenyReason } from "../../gateway/pipeline/ports.ts";
import type { PullHead } from "./api.ts";

/**
 * Why a merge can't go ahead on the pull request as it stands: already
 * merged, closed, or its head moved off the commit the caller named. heel
 * checks this before any rule runs, so the message says no rule was checked.
 * Null when the pull request is open at the expected head.
 */
export function pullMergeRefusal(
  pull: PullHead,
  number: number,
  expected: { sha: string | undefined; named: string },
): { reason: HardDenyReason; detail: string } | null {
  if (pull.merged) return refusal("already_merged", `PR #${number} is already merged.`);
  if (pull.state !== "open") return refusal("not_open", `PR #${number} is closed.`);
  if (expected.sha !== undefined && expected.sha !== pull.sha) {
    const moved = `PR #${number}'s head is ${pull.sha}, not the ${expected.named} you passed.`;
    return refusal("head_moved", moved);
  }
  return null;
}

function refusal(reason: HardDenyReason, what: string): { reason: HardDenyReason; detail: string } {
  return { reason, detail: `${what} No rule was checked and nothing ran.` };
}
