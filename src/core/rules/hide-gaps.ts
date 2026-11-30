import { hideEntriesFor, type RuleSet } from "./evaluate.ts";

/**
 * Accounts the `hide:` entries can't reach into: their owner's hide entries
 * (or the org file's) exist, but some of the account's responses have no
 * shape heel knows, so they pass through in full (I-46). Information only:
 * it never changes a decision or stops rules loading. Pure.
 */

export interface HideGapAccount {
  alias: string;
  /** The owner's user name: their rules file's hide entries apply to the account. */
  owner: string;
  /** Operations heel can't hide in, as `<METHOD> <path>`. */
  unhideable: readonly string[];
}

export interface HideGap {
  alias: string;
  operations: readonly string[];
}

export function hideGaps(set: RuleSet | null, accounts: readonly HideGapAccount[]): HideGap[] {
  if (set === null) return [];
  return accounts
    .filter((a) => a.unhideable.length > 0 && hideEntriesFor(set, a.owner).length > 0)
    .map((a) => ({ alias: a.alias, operations: a.unhideable }));
}

/** What `heel rules check` prints and the rules-load log says, after its `warning:` label. */
export function hideGapMessage(gap: HideGap): string {
  const n = gap.operations.length;
  let rest = `${n} of its operations have no x-heel-hide mapping, so agents see those responses in full.`;
  if (n === 1) {
    rest = "1 of its operations has no x-heel-hide mapping, so agents see that response in full.";
  }
  return `your hide: section can't hide anything from "${gap.alias}". ${rest}`;
}
