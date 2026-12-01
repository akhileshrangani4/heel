import { lineDiff } from "../../drafting/draft.ts";
import { type ProposalPreview, ruleYaml } from "../../proposals/preview.ts";
import { ownerListedTools, proposedToolProblems } from "../../proposals/tool-names.ts";
import { type DeliveryView, deliveriesFor } from "../../store/deliveries.ts";
import type { ProposalRow } from "../../store/proposals.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { nameOf } from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { hideInWords } from "../ui/hide-words.ts";
import type { ProposalPageProps } from "../ui/proposals.ts";
import { ruleInWords } from "../ui/rule-words.ts";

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
  const ownRules = currentRules(deps, row, effect);
  const existingNames = ownRules
    .map((rule) => rule.ref.name)
    .filter((name): name is string => name !== null);
  // heel's suggestions go right before the rule that asked.
  const placedBefore = placement(ownRules.find((rule) => rule.hash === row.rules[0]?.before));
  const stored = storedWorkdirs(effect);
  const problems = toolProblems(deps, row);
  return {
    id: row.id,
    agent: where?.agent ?? nameOf(deps, "agent", row.agentId),
    status: row.status,
    reason: row.reason,
    origin: row.origin,
    file: where?.display ?? "your rules file",
    rules: row.rules.map((r, i) => ({
      yaml: ruleYaml(r.rule),
      words: ruleInWords(r.rule),
      why: r.why,
      problem: problems[i] ?? null,
    })),
    hide: row.hide.map((h) => ({
      yaml: ruleYaml(h.entry),
      words: hideInWords(h.entry),
      why: h.why,
    })),
    workdirs: row.workdirs.map((w, i) => ({ ...w, stored: stored[i] ?? null })),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    decision: decisionOf(deps, row),
    now,
    effect: effectView(effect, existingNames, placedBefore),
    reject: {
      action: `/proposals/${encodeURIComponent(row.id)}/reject`,
      csrfToken: session.csrfToken,
    },
    outcome: outcomeOf(query, row),
    deliveries: deliveriesOf(deps, session, row, now),
  };
}

/**
 * The viewer's own notifications, while the proposal waits on them. heel's
 * own drafted proposals send none, so they show none rather than "nothing reached you".
 */
function deliveriesOf(
  deps: HumanPlaneDeps,
  session: SessionView,
  row: ProposalRow,
  now: Date,
): readonly DeliveryView[] | null {
  if (row.origin !== "agent" || row.status !== "pending" || row.expiresAt <= now) return null;
  return deliveriesFor(deps.db, deps.orgId, { proposalId: row.id }, session.userId);
}

/** #395: each rule naming a tool its MCP account doesn't have, among the accounts the owner's agents use. */
function toolProblems(deps: HumanPlaneDeps, row: ProposalRow): (string | null)[] {
  const owner = { orgId: deps.orgId, ownerId: row.ownerId };
  return proposedToolProblems(row.rules, ownerListedTools(deps.db, owner, deps.listedTools));
}

/** The owner's rules as they are now, when the change could be previewed. */
function currentRules(deps: HumanPlaneDeps, row: ProposalRow, effect: ProposalPreview) {
  if (effect.ok && deps.rules.set !== null) {
    return deps.rules.set.owners.get(nameOf(deps, "user", row.ownerId))?.rules ?? [];
  }
  return [];
}

function placement(anchor: ReturnType<typeof currentRules>[number] | undefined) {
  if (anchor === undefined) return null;
  return {
    rule: anchor.ref.name ?? `the rule on line ${anchor.ref.line}`,
    above: anchor.index - 1,
  };
}

/** Where each proposed workdir would be stored; none when the change can't be made. */
function storedWorkdirs(effect: ProposalPreview): readonly string[] {
  if (effect.ok) return effect.added;
  return [];
}

function decisionOf(deps: HumanPlaneDeps, row: ProposalRow): ProposalPageProps["decision"] {
  if (row.decidedBy === null || row.decidedAt === null) return null;
  return { by: nameOf(deps, "user", row.decidedBy), at: row.decidedAt };
}

function effectView(
  effect: ProposalPreview,
  existingNames: string[],
  placedBefore: ReturnType<typeof placement>,
): ProposalPageProps["effect"] {
  if (effect.ok) {
    return {
      ok: true,
      sha: effect.sha,
      existing: effect.existing,
      existingNames,
      placedBefore,
      diff: lineDiff(effect.before, effect.after),
    };
  }
  return { ok: false, code: effect.code, message: effect.message };
}

/** Only the outcome the proposal actually had, whatever the link says. */
function outcomeOf(query: Record<string, string>, row: ProposalRow): ProposalPageProps["outcome"] {
  if ("applied" in query && row.status === "applied") return "applied";
  if ("rejected" in query && row.status === "rejected") return "rejected";
  return null;
}
