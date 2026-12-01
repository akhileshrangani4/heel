import type { HardDenyReason } from "../../gateway/pipeline/ports.ts";
import type { PullHead } from "./api.ts";

export function pullMergeRefusal(
  pull: PullHead,
  number: number,
  expected: { sha: string | undefined; named: "expected_sha" | "--match-head-commit" },
): { reason: HardDenyReason; detail: string } | null {
  if (pull.merged) return refusal("already_merged", `PR #${number} is already merged.`);
  if (pull.state !== "open") return refusal("not_open", `PR #${number} is closed.`);
  if (expected.sha !== undefined && expected.sha !== pull.sha) {
    return refusal("head_moved", `PR #${number}'s head isn't the ${expected.named} you passed.`);
  }
  return null;
}

function refusal(reason: HardDenyReason, what: string): { reason: HardDenyReason; detail: string } {
  return { reason, detail: `${what} No rule was checked and nothing ran.` };
}
