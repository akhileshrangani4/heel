import { lineDiff } from "../../drafting/draft.ts";
import { type ProposalPreview, ruleYaml } from "../../proposals/preview.ts";
import type { ProposalRow } from "../../store/proposals.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { nameOf } from "../http.ts";
import type { SessionView } from "../sessions.ts";
import type { ProposalPageProps } from "../ui/proposals.ts";
import { hideInWords, ruleInWords } from "../ui/rule-words.ts";

/**
 * What a proposal's page shows: the stored proposal, where its rules would
 * go, and the owner's rules file after the change.
 */
export function proposalView(
  deps: HumanPlaneDeps,
  session: SessionView,
  row: ProposalRow,
  { where, effect }: { where: { display: string; agent: string } | null; effect: ProposalPreview },
  query: Record<string, string>,
  now: Date,
): ProposalPageProps {
  const ownRules =
    effect.ok && deps.rules.set !== null
      ? (deps.rules.set.owners.get(nameOf(deps, "user", row.ownerId))?.rules ?? [])
      : [];
  const existingNames = ownRules
    .map((rule) => rule.ref.name)
    .filter((name): name is string => name !== null);
  // heel's suggestions go right before the rule that asked.
  const anchor = ownRules.find((rule) => rule.hash === row.rules[0]?.before);
  const placedBefore =
    anchor === undefined
      ? null
      : {
          rule: anchor.ref.name ?? `the rule on line ${anchor.ref.line}`,
          above: anchor.index - 1,
        };
  return {
    id: row.id,
    agent: where?.agent ?? nameOf(deps, "agent", row.agentId),
    status: row.status,
    reason: row.reason,
    origin: row.origin,
    file: where?.display ?? "your rules file",
    rules: row.rules.map((r) => ({
      yaml: ruleYaml(r.rule),
      words: ruleInWords(r.rule),
      why: r.why,
    })),
    hide: row.hide.map((h) => ({
      yaml: ruleYaml(h.entry),
      words: hideInWords(h.entry),
      why: h.why,
    })),
    workdirs: row.workdirs.map((w, i) => ({
      ...w,
      stored: effect.ok ? (effect.added[i] ?? null) : null,
    })),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    decision:
      row.decidedBy === null || row.decidedAt === null
        ? null
        : { by: nameOf(deps, "user", row.decidedBy), at: row.decidedAt },
    now,
    effect: effect.ok
      ? {
          ok: true,
          sha: effect.sha,
          existing: effect.existing,
          existingNames,
          placedBefore,
          diff: lineDiff(effect.before, effect.after),
        }
      : effect,
    reject: {
      action: `/proposals/${encodeURIComponent(row.id)}/reject`,
      csrfToken: session.csrfToken,
    },
    // Only the outcome the proposal actually had, whatever the link says.
    outcome:
      "applied" in query && row.status === "applied"
        ? "applied"
        : "rejected" in query && row.status === "rejected"
          ? "rejected"
          : null,
  };
}
