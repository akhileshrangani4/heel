import { describeRule } from "../core/rules/cases.ts";
import type { CompiledRule } from "../core/rules/compile.ts";
import { type RuleSet, rulesFor } from "../core/rules/evaluate.ts";
import { type RuleFacts, resolveField } from "../core/rules/facts.ts";
import { evalCondition } from "../core/rules/match.ts";
import type { ConnectionRequestDetails } from "../store/agent-requests.ts";
import { mcpProvider } from "../vault/providers.ts";
import type { ServiceAction } from "./actions.ts";

/**
 * Which of the owner's rules, and the requesting agent's grants, would cover
 * a new account. Approving a connection loosens things: a rule that names no
 * account covers the new one at once. The request page lists these before
 * the passkey. Pure.
 *
 * A rule covers the account when its account and provider conditions, if it
 * has any, hold for it. Its other conditions (the action, the tool, the
 * arguments) only narrow which calls it lets through, so the page says "for
 * calls it matches" rather than guessing a verdict from a made-up call.
 * Rules that only deny are left out: they can't let anything through.
 */

export interface CoveringRule {
  /** As `heel rules test` names a rule, or "grant <id>". */
  rule: string;
  decision: "allow" | "ask";
  /** True when it names this account or provider; false when it names no account at all. */
  namesIt: boolean;
}

/**
 * What happens to one kind of call once the account is connected. `depends`
 * when the deciding rule looks at something only a real call has (its
 * arguments, action, recipients or counts), so the page can't say for sure.
 */
export type ActionOutcome = "allow" | "ask" | "deny" | "depends";

export interface ActionDecision extends ServiceAction {
  outcome: ActionOutcome;
  /** The deciding rule, as `heel rules test` names it; null when no rule matches (denied). */
  rule: string | null;
  /** The deciding rule names this account, provider or agent. */
  namesIt: boolean;
}

/**
 * Per action for a built-in service; one outcome for every call when heel
 * has no definition to tell calls apart (an MCP server is never `kind: read`, I-20).
 */
export type ActionCoverage =
  | { kind: "actions"; actions: readonly ActionDecision[] }
  | { kind: "opaque"; outcome: ActionOutcome; rule: string | null; namesIt: boolean };

export interface Coverage {
  rules: CoveringRule[];
  /** The owner's rollout mode. Watch lets calls through that rules would deny or ask about. */
  mode: "enforce" | "watch";
  actions: ActionCoverage;
}

/** Conditions that decide whether a rule can apply to this agent on this account at all. */
const SCOPE_KEYS: ReadonlySet<string> = new Set(["account", "provider", "agent"]);

function covers(rule: CompiledRule, facts: { agent: string; account: string; provider: string }) {
  const scoped = rule.conditions.filter(
    (c) => c.field.kind === "text" && SCOPE_KEYS.has(c.field.name),
  );
  const holds = scoped.every(
    (c) => evalCondition(c, resolveField({ ...facts, items: 1 }, c.field)) === true,
  );
  return { holds, namesIt: scoped.length > 0 };
}

/** The conditions that pick out an account: its name and its provider. */
const ACCOUNT_SCOPE: ReadonlySet<string> = new Set(["account", "provider"]);

/**
 * Which accounts a rule can apply to, seen from this one: `this` when its
 * `account` (and any `provider`) conditions hold for it; `provider` when only
 * a `provider` condition names it, so it covers every account of that
 * service; `every` when it has no account or provider condition at all;
 * `other` when such a condition rules this account out.
 */
export type AccountScope = "this" | "provider" | "every" | "other";

export function accountScope(rule: CompiledRule, details: ConnectionRequestDetails): AccountScope {
  const scoped = rule.conditions.filter(
    (c) => c.field.kind === "text" && ACCOUNT_SCOPE.has(c.field.name),
  );
  if (scoped.length === 0) return "every";
  const facts = { agent: "", account: details.alias, provider: storedProvider(details), items: 1 };
  if (!scoped.every((c) => evalCondition(c, resolveField(facts, c.field)) === true)) return "other";
  // An MCP server's provider is `mcp:<alias>`: naming it names this one account.
  const byAccount = scoped.some((c) => c.field.kind === "text" && c.field.name === "account");
  if (byAccount || details.provider === "mcp") return "this";
  return "provider";
}

/**
 * Whether a rule names this account: it has an `account` or `provider`
 * condition, and every such condition holds for the account. A rule that
 * names only an agent, or nothing, covers every account but names none.
 */
export function namesAccount(rule: CompiledRule, details: ConnectionRequestDetails): boolean {
  const scope = accountScope(rule, details);
  return scope === "this" || scope === "provider";
}

/** Fields every call on the account has before it's made; `tool` and `kind` only with a definition. */
const ACCOUNT_KEYS: ReadonlySet<string> = new Set(["account", "provider", "agent", "kind"]);
const TOOL_KEYS: ReadonlySet<string> = new Set([...ACCOUNT_KEYS, "tool"]);

/**
 * A rule against what's known before any call: a definite false on a known
 * field means it never applies; a condition on anything else (arguments,
 * action, recipients, counts, state checks) means it depends on the call.
 */
function staticOutcome(
  rule: CompiledRule,
  facts: RuleFacts,
  known: ReadonlySet<string>,
): "match" | "no_match" | "depends" {
  let depends = rule.items !== null || rule.stateChecks.length > 0;
  for (const condition of rule.conditions) {
    if (condition.field.kind === "text" && known.has(condition.field.name)) {
      if (evalCondition(condition, resolveField(facts, condition.field)) !== true) {
        return "no_match";
      }
    } else {
      depends = true;
    }
  }
  if (depends) return "depends";
  return "match";
}

/** The first rule that decides what's known, and what it says: its decision, or `depends`. */
function firstDecider(
  rules: readonly CompiledRule[],
  facts: RuleFacts,
  known: ReadonlySet<string>,
): { rule: CompiledRule; outcome: ActionOutcome } | null {
  for (const rule of rules) {
    if (rule.watch) continue;
    const found = staticOutcome(rule, facts, known);
    if (found === "no_match") continue;
    if (found === "depends") return { rule, outcome: "depends" };
    return { rule, outcome: rule.decision };
  }
  return null;
}

/** The first rule that decides what's known, in evaluation order, then grants as `evaluate` applies them. */
function decideKnown(
  rules: readonly CompiledRule[],
  grants: readonly { id: string; rule: CompiledRule }[],
  facts: RuleFacts,
  known: ReadonlySet<string>,
): { outcome: ActionOutcome; rule: string | null; namesIt: boolean } {
  const scope = { agent: facts.agent, account: facts.account, provider: facts.provider ?? "" };
  const decided = firstDecider(rules, facts, known);
  const outcome = decided?.outcome ?? "deny";
  const decider = decided?.rule ?? null;
  // Grants answer only an owner rule's ask or a call no rule covers (evaluate.ts, grantable).
  if ((outcome === "ask" && decider?.layer === "owner") || decider === null) {
    const grant = grants.find((g) => staticOutcome(g.rule, facts, known) === "match");
    if (grant !== undefined) {
      return {
        outcome: "allow",
        rule: `grant ${grant.id}`,
        namesIt: covers(grant.rule, scope).namesIt,
      };
    }
  }
  if (decider === null) return { outcome, rule: null, namesIt: false };
  return { outcome, rule: describeRule(decider), namesIt: covers(decider, scope).namesIt };
}

/** An MCP account is stored, and matched by rules, as `mcp:<alias>`. */
function storedProvider(details: ConnectionRequestDetails): string {
  if (details.provider === "mcp") return mcpProvider(details.alias);
  return details.provider;
}

function ownerRules(set: RuleSet | null, owner: string): readonly CompiledRule[] {
  if (set === null) return [];
  return rulesFor(set, owner);
}

function callKind(read: boolean): "read" | "write" {
  if (read) return "read";
  return "write";
}

function coverageMode(mode: string): Coverage["mode"] {
  if (mode === "enforce") return "enforce";
  return "watch";
}

function actionCoverage(
  listed: readonly ServiceAction[] | null,
  ordered: readonly CompiledRule[],
  grants: readonly { id: string; rule: CompiledRule }[],
  base: RuleFacts,
): ActionCoverage {
  if (listed === null) {
    return { kind: "opaque", ...decideKnown(ordered, grants, base, ACCOUNT_KEYS) };
  }
  return {
    kind: "actions",
    actions: listed.map((action) => ({
      ...action,
      ...decideKnown(
        ordered,
        grants,
        { ...base, tool: action.tool, kind: callKind(action.read) },
        TOOL_KEYS,
      ),
    })),
  };
}

export function coverage(
  set: RuleSet | null,
  owner: string,
  agent: string,
  details: ConnectionRequestDetails,
  extra: {
    grants: readonly { id: string; rule: CompiledRule }[];
    mode: string;
    /** The service's own actions (requests/actions.ts); null when heel has no definition for it. */
    actions?: readonly ServiceAction[] | null;
  },
): Coverage {
  const facts = { agent, account: details.alias, provider: storedProvider(details) };
  const ordered = ownerRules(set, owner);
  const rules: CoveringRule[] = [];
  for (const rule of ordered) {
    // Deny rules can't let anything through; watch rules never decide.
    if (rule.decision === "deny" || rule.watch) continue;
    const { holds, namesIt } = covers(rule, facts);
    if (holds) rules.push({ rule: describeRule(rule), decision: rule.decision, namesIt });
  }
  for (const grant of extra.grants) {
    const { holds, namesIt } = covers(grant.rule, facts);
    if (holds) rules.push({ rule: `grant ${grant.id}`, decision: "allow", namesIt });
  }
  const base: RuleFacts = { ...facts, items: 1 };
  const actions = actionCoverage(extra.actions ?? null, ordered, extra.grants, base);
  return { rules, mode: coverageMode(extra.mode), actions };
}
