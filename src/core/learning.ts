import { createHash } from "node:crypto";
import type { Call } from "./call.ts";
import { recipientsKey, recipientsOf } from "./learned-match.ts";
import {
  compiled,
  draft,
  evidence,
  type Group,
  ownFields,
  stillAskedBy,
} from "./learning-draft.ts";
import { type CompiledRule, ruleContentHash } from "./rules/compile.ts";
import { plainMatch, type RuleSet } from "./rules/evaluate.ts";
import { factsOf } from "./rules/facts.ts";

/**
 * Learning from what you approve. heel groups the requests a
 * person decided in the last 30 days and, where they keep making the same
 * decision, drafts a rule that would make it for them. A suggestion is only
 * a draft: it becomes a proposal the person reads and adds with a passkey.
 * No model decides anything here. Pure.
 *
 * A suggested rule changes nothing but the requests it rests on:
 *
 * - It goes right before the rule that asked (`before`), with that rule's
 *   conditions as well as its own, so it only decides calls that rule would
 *   have asked about. Every rule above it still decides first.
 * - It names the agent, the account, the action and the tool, and exactly
 *   what the calls had in common that a rule can match: the repo, the
 *   calendar, and the exact set of recipients (or none at all). Calls with
 *   different recipients are different groups, so one approval can't widen
 *   another's, and a rule for mail to a and b doesn't cover mail to a alone.
 * - It says `persistence: false`, so it never matches a call that outlives
 *   heel (a filter that forwards mail, a workflow push, I-70) and doesn't
 *   count as naming one; groups with such a call aren't learned from at all.
 * - An allow needs a repo, a calendar or recipients: "allow this action with
 *   any arguments" goes past what was approved. A deny needs none.
 * - It matches no call the person decided the other way in the window.
 * - It isn't suggested when the rule that asked has a count or a state check,
 *   has changed or gone, or no longer asks about these calls; nor for org asks.
 * - It needs `decisions` decisions on at least `days` different days (UTC),
 *   so a burst of asks in one sitting doesn't earn a rule.
 */

export const LEARNING_WINDOW_DAYS = 30;
/** How many suggestions are shown at once: few, so each is read. */
export const MAX_LEARNED = 5;

export interface DecidedCall {
  agentName: string;
  decision: "approved" | "denied";
  at: Date;
  /** The normalized call, as the request stored it. */
  call: Call;
  /** The rule that asked, as it stands now; null when it changed, went, or was an org rule. */
  askedBy: CompiledRule | null;
}

export interface LearningThreshold {
  /** Decisions needed, at least 2. */
  decisions: number;
  /** Different days they must fall on, at least 1. */
  days: number;
}

export interface LearnedRule {
  /** Names this exact suggestion: what reviewing it takes. */
  key: string;
  /**
   * Names the kind of request (agent, decision, account, action, repo,
   * calendar), whatever the recipients: what dismissing hides, so a
   * dismissed suggestion doesn't come back as a near copy.
   */
  kindKey: string;
  agentId: string;
  agentName: string;
  decision: "allow" | "deny";
  /** The rule as heel would propose it, the asking rule's conditions included. */
  rule: { match: Record<string, unknown>; then: "allow" | "deny" };
  /**
   * Only what heel drew from the agent's own calls (agent, account, action,
   * tool, repo, calendar, recipients, persistence): what an agent may see.
   * The asking rule's conditions are the owner's, never shown to an agent.
   */
  own: Record<string, unknown>;
  /** The hash of the owner rule it goes right before: the one that asked. */
  before: string;
  /** How many decisions it rests on, and on how many days. */
  count: number;
  days: number;
  since: Date;
  /** The evidence, in words: "approved 6 times on 3 days since Nov 12, all to work.com". */
  evidence: string;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

function hash(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 24);
}

/** A suggestion's key: the same agent and rule always give the same key. */
export function learnedKey(agentId: string, rule: Record<string, unknown>): string {
  return hash([agentId, ruleContentHash(rule as Parameters<typeof ruleContentHash>[0])]);
}

/** A suggested rule's kind key (see LearnedRule.kindKey), read back from the rule itself. */
export function kindKeyOf(
  agentId: string,
  rule: { match: Record<string, unknown>; then: string },
): string {
  const text = (key: string) => {
    const value = rule.match[key];
    if (typeof value === "string") return value;
    return "";
  };
  return hash([
    agentId,
    rule.then,
    text("account"),
    subjectKey(text("action"), text("tool")),
    text("repo"),
    text("calendar"),
  ]);
}

/** The action a rule names, or its tool when it names no action. */
function subjectKey(action: string, tool: string): string {
  if (action === "") return `tool:${tool}`;
  return action;
}

const OPPOSITE: Record<DecidedCall["decision"], DecidedCall["decision"]> = {
  approved: "denied",
  denied: "approved",
};

function later(a: DecidedCall, b: DecidedCall): DecidedCall {
  if (b.at > a.at) return b;
  return a;
}

function earlier(a: DecidedCall, b: DecidedCall): DecidedCall {
  if (b.at < a.at) return b;
  return a;
}

export function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * The rules worth suggesting to `owner` (a user name) from what they decided,
 * most decisions first, at most `limit`. `skip` holds kind keys not to offer:
 * dismissed, or already waiting as a proposal.
 */
export function learnRules(
  decided: readonly DecidedCall[],
  input: {
    owner: string;
    rules: RuleSet | null;
    threshold: LearningThreshold;
    now: Date;
    skip?: ReadonlySet<string>;
    limit?: number;
    /** Only this agent's suggestions, so other agents' can't crowd them out of `limit`. */
    agentId?: string;
    /** Whether a live standing approval lets this agent's calls past this rule. */
    standing?: (agentId: string, ruleHash: string) => boolean;
  },
): LearnedRule[] {
  const from = input.now.getTime() - LEARNING_WINDOW_DAYS * DAY_MS;
  const recent = decided.filter((d) => d.at.getTime() >= from && d.at <= input.now);
  const groups = new Map<string, Group>();
  for (const d of recent) {
    const byAction = d.call.action !== undefined;
    const subject = d.call.action ?? d.call.tool;
    const recipients = recipientsOf(d.call);
    const key = [
      d.call.agentId,
      d.decision,
      d.call.account,
      String(byAction),
      subject,
      d.call.tool,
      String(d.call.persistence === true),
      d.call.repo ?? "",
      d.call.calendar ?? "",
      recipientsKey(recipients),
      d.askedBy?.hash ?? "",
    ].join("\u0000");
    const group = groups.get(key) ?? {
      agentId: d.call.agentId,
      agentName: d.agentName,
      decision: d.decision,
      account: d.call.account,
      subject,
      byAction,
      tool: d.call.tool,
      persistent: d.call.persistence === true,
      repo: d.call.repo,
      calendar: d.call.calendar,
      recipients,
      asker: d.askedBy,
      calls: [],
    };
    group.calls.push(d);
    groups.set(key, group);
  }

  const learned: LearnedRule[] = [];
  for (const group of groups.values()) {
    if (input.agentId !== undefined && group.agentId !== input.agentId) continue;
    const { asker } = group;
    if (asker === null || asker.items !== null || asker.stateChecks.length > 0) continue;
    if (asker.layer !== "owner" || asker.watch) continue;
    if (group.recipients.kind === "unreadable" || group.persistent) continue;
    // A deny would stop calls a standing approval of the owner's lets through today.
    if (group.decision === "denied" && input.standing?.(group.agentId, asker.hash) === true) {
      continue;
    }
    const count = group.calls.length;
    const days = new Set(group.calls.map((c) => dayOf(c.at))).size;
    if (count < input.threshold.decisions || days < input.threshold.days) continue;
    const r = group.recipients.kind;
    const shaped = group.repo !== undefined || group.calendar !== undefined || r === "addresses";
    if (group.decision === "approved" && !shaped) continue;

    const rule = draft(group, asker);
    if (rule === null) continue;
    const kindKey = kindKeyOf(group.agentId, rule);
    if (input.skip?.has(kindKey) === true) continue;
    const candidate = compiled(rule);
    if (candidate === null) continue;

    // It matches every call it rests on, and none decided the other way.
    if (group.calls.some((d) => plainMatch(candidate, factsOf(d.call, d.agentName)) !== true)) {
      continue;
    }
    const opposite = OPPOSITE[group.decision];
    const contradicted = recent.some(
      (d) =>
        d.decision === opposite && plainMatch(candidate, factsOf(d.call, d.agentName)) !== false,
    );
    if (contradicted) continue;

    // Only what that rule still asks about: a rule added or changed since decides it.
    const latest = group.calls.reduce(later);
    if (!stillAskedBy(input.rules, input.owner, latest, asker)) continue;

    const since = group.calls.reduce(earlier).at;
    learned.push({
      key: learnedKey(group.agentId, rule),
      kindKey,
      agentId: group.agentId,
      agentName: group.agentName,
      decision: rule.then,
      rule,
      own: ownFields(group),
      before: asker.hash,
      count,
      days,
      since,
      evidence: evidence(group, count, days, since),
    });
  }
  return learned
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, input.limit ?? MAX_LEARNED);
}
