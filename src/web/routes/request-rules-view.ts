import { compileRulesText } from "../../config/rules.ts";
import type { RuleSet } from "../../core/rules/evaluate.ts";
import { lineDiff } from "../../drafting/draft.ts";
import { ruleScopes, rulesNaming } from "../../proposals/names-account.ts";
import { ruleYaml } from "../../proposals/preview.ts";
import type { ConnectionRequestRow } from "../../store/agent-requests.ts";
import {
  agentProposalsAppliedSince,
  type ProposalRow,
  waitingAgentProposal,
} from "../../store/proposals.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { nameOf } from "../http.ts";
import { hideInWords } from "../ui/hide-words.ts";
import type { ActiveRulesProps, WithRulesProps } from "../ui/request-rules.ts";
import { ruleInWords } from "../ui/rule-words.ts";
import { proposalEffect } from "./proposal-effect.ts";
import { requestCoverage } from "./request-coverage-view.ts";

/**
 * A connection request and the agent's waiting rule proposal that names its
 * account, shown and approved together (#257). Only the agent's own proposal
 * counts (heel's suggestions stand alone), and only when one of its rules has
 * an `account` or `provider` condition that holds for this account.
 */

/** The agent's waiting proposal that names this request's account, if there is one. */
export function proposalFor(
  deps: HumanPlaneDeps,
  row: ConnectionRequestRow,
  now: Date,
): ProposalRow | null {
  if (row.status !== "pending" || row.expiresAt <= now) return null;
  const proposal = waitingAgentProposal(deps.db, deps.orgId, row.agentId, now);
  if (proposal === null || proposal.ownerId !== row.ownerId) return null;
  if (rulesNaming(proposal.rules, row.details) === null) return null;
  return proposal;
}

/** The owner's rules with the proposal's file in place of theirs: what applying it makes. */
function setWith(deps: HumanPlaneDeps, owner: string, text: string, file: string, display: string) {
  const compiled = compileRulesText(text, file, display, "owner");
  if (!compiled.ok) return null;
  const owners = new Map(deps.rules.set?.owners ?? []);
  owners.set(owner, compiled.file);
  const set: RuleSet = { org: deps.rules.set?.org ?? null, owners };
  return set;
}

/** The combined page's part about the rules, or null when the request has none waiting with it. */
export function withRulesView(
  deps: HumanPlaneDeps,
  row: ConnectionRequestRow,
  now: Date,
): WithRulesProps | null {
  const proposal = proposalFor(deps, row, now);
  if (proposal === null) return null;
  const scopes = ruleScopes(proposal.rules, row.details) ?? [];
  const { where, effect } = proposalEffect(deps, proposal);
  const owner = nameOf(deps, "user", row.ownerId);
  // Where each rule lands; before the file can be read, the proposal's own order.
  let positions = proposal.rules.map((_, i) => i + 1);
  if (effect.ok) positions = effect.positions;
  const base = {
    proposalId: proposal.id,
    reason: proposal.reason,
    file: where?.display ?? "your rules file",
    rules: proposal.rules.map((r, i) => ({
      yaml: ruleYaml(r.rule),
      words: ruleInWords(r.rule),
      scope: scopes[i] ?? ("other" as const),
      position: positions[i] ?? i + 1,
    })),
    hide: proposal.hide.map((h) => ({ yaml: ruleYaml(h.entry), words: hideInWords(h.entry) })),
    expiresAt: proposal.expiresAt,
  };
  if (!effect.ok) {
    return {
      ...base,
      workdirs: proposal.workdirs.map((w) => ({ path: w.path, stored: null })),
      effect: { ok: false, code: effect.code, message: effect.message },
    };
  }
  if (where === null) return null;
  const set = setWith(deps, owner, effect.after, where.file, where.display);
  return {
    ...base,
    workdirs: proposal.workdirs.map((w, i) => ({ path: w.path, stored: effect.added[i] ?? null })),
    effect: {
      ok: true,
      sha: effect.sha,
      diff: lineDiff(effect.before, effect.after),
      coverage: requestCoverage(deps, row, set, now),
    },
  };
}

/**
 * Rules the owner already added from this agent's proposal while the request
 * waited, that name its account: on another connection's page, or their own.
 * The page says they're active, not waiting.
 */
export function activeRulesView(
  deps: HumanPlaneDeps,
  row: ConnectionRequestRow,
): ActiveRulesProps | null {
  const applied = agentProposalsAppliedSince(deps.db, deps.orgId, row.agentId, row.createdAt);
  for (const proposal of applied) {
    const names = rulesNaming(proposal.rules, row.details);
    if (names === null || proposal.decidedAt === null) continue;
    return {
      proposalId: proposal.id,
      count: names.filter(Boolean).length,
      total: proposal.rules.length,
      at: proposal.decidedAt,
      withRequest: proposal.requestId,
      here: proposal.requestId === row.id,
    };
  }
  return null;
}
