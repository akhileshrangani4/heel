import { both, type Condition, either, isOps, listed, spelled } from "./condition-words.ts";
import { ACTION_PHRASES } from "./summary.ts";

/**
 * A proposed rule or hide entry in plain words, for the approval page:
 * "claude-code may open a GitHub issue on github without
 * asking you." Pure, and built from the rule heel will write, never from the
 * agent's why, so the sentence says what the rule does, not what the agent
 * says it does.
 *
 * Every match key ends up in the sentence. A key with no wording of its own
 * is spelled out as it is ("when args.force is true"), never dropped, so a
 * condition can't hide behind a friendly sentence. The YAML stays on the page
 * for anyone who wants it.
 */

/** Reads by service, for actions the summaries have no phrase for. */
const READS: Readonly<Record<string, string>> = {
  "github.read": "read GitHub",
  "calendar.read": "read calendars",
  "linear.read": "read Linear",
  "notion.read": "read Notion",
  "slack.read": "read Slack",
  "stripe.read": "read Stripe",
  "email.read": "read email",
};

function actionWords(action: string): string {
  return ACTION_PHRASES[action] ?? READS[action] ?? `do ${action}`;
}

/** `listed` for a key the match may leave out: null when it does. */
function listedKey(condition: Condition | undefined, name: (value: string) => string) {
  if (condition === undefined) return null;
  return listed(condition, name);
}

function toolWords(tool: string): string {
  return tool.replace(/[_-]+/g, " ").trim();
}

function kindWords(kind: string): string {
  if (kind === "read") return "read anything";
  return "make changes";
}

/** The subcommand in words: "" when there is none, null when it isn't a plain list. */
function subcommandWords(condition: Condition | undefined): string | null {
  if (condition === undefined) return "";
  return listed(condition, (s) => s);
}

/** What the rule lets or stops the agent do, and which keys that used up. */
function doing(match: Record<string, Condition>): { what: string; used: string[] } {
  if (match["action"] !== undefined) {
    const words = listed(match["action"], actionWords);
    // A tool named alongside it narrows it to that one: "(with get issue)", not "when tool is get_issue".
    const tool = listedKey(match["tool"], toolWords);
    if (words !== null && tool !== null)
      return { what: `${words} (with ${tool})`, used: ["action", "tool"] };
    return {
      what: words ?? `do anything whose action ${spelled(match["action"])}`,
      used: ["action"],
    };
  }
  if (match["kind"] !== undefined) {
    const words = listed(match["kind"], kindWords);
    if (words !== null) return { what: words, used: ["kind"] };
  }
  if (match["command"] !== undefined) {
    const command = listed(match["command"], (c) => c);
    const sub = subcommandWords(match["subcommand"]);
    if (command !== null && sub === "") return { what: `run ${command}`, used: ["command"] };
    if (command !== null && sub !== null) {
      return { what: `run ${command} ${sub}`, used: ["command", "subcommand"] };
    }
  }
  if (match["tool"] !== undefined) {
    const tool = listed(match["tool"], toolWords);
    if (tool !== null) return { what: `use ${tool}`, used: ["tool"] };
  }
  return { what: "do anything", used: [] };
}

/** Where: one account, any account of a service, or any account. */
function where(match: Record<string, Condition>): { text: string; used: string[] } {
  if (match["account"] !== undefined) {
    const account = listed(match["account"], (a) => a);
    if (account !== null) return { text: ` on ${account}`, used: ["account"] };
  }
  if (match["provider"] !== undefined) {
    const provider = listed(match["provider"], (p) => p);
    if (provider !== null)
      return { text: ` on any of your ${provider} accounts`, used: ["provider"] };
  }
  // An account that isn't a plain list is spelled out with the other conditions.
  if (match["account"] !== undefined) return { text: "", used: [] };
  return { text: " on any of your accounts", used: [] };
}

/**
 * A clause after the action: a phrase that reads on its own ("in acme/web"),
 * or a condition gathered after one "when" ("anyone it goes to is at x.com").
 */
type Clause = { pre: string } | { when: string };

/** Recipients, which have the most ways to be written. */
function recipients(condition: Condition): Clause[] {
  const plain = listed(condition, (a) => a);
  if (plain !== null) return [{ pre: `to ${plain}` }];
  if (!isOps(condition)) return [{ when: `recipients ${spelled(condition)}` }];
  return Object.entries(condition).map(([op, value]): Clause => {
    switch (op) {
      case "all_domain_in":
        return { pre: `only to people at ${either((value as unknown[]).map(String))}` };
      case "any_domain_in":
        return { when: `anyone it goes to is at ${either((value as unknown[]).map(String))}` };
      case "max":
        if (value === 0) return { pre: "with no one invited or addressed" };
        if (value === 1) return { pre: "to at most 1 person" };
        return { pre: `to at most ${String(value)} people` };
      case "equals":
        if (Array.isArray(value) && value.length === 0) {
          return { pre: "with no one invited or addressed" };
        }
        if (Array.isArray(value)) return { pre: `only to exactly ${both(value.map(String))}` };
        return { when: `recipients ${spelled({ [op]: value })}` };
      case "all_in_thread":
        return { pre: "only to people already on the thread" };
      default:
        return { when: `recipients ${spelled({ [op]: value })}` };
    }
  });
}

/** The clauses for one remaining key: worded where heel knows the key, spelled out where it doesn't. */
function clauses(key: string, condition: Condition): Clause[] {
  const spelledOut: Clause = { when: `${key} ${spelled(condition)}` };
  const named = (prefix: string): Clause => {
    const value = listed(condition, (v) => v);
    if (value === null) return spelledOut;
    return { pre: `${prefix} ${value}` };
  };
  switch (key) {
    case "agent":
      return [{ when: `the agent ${spelled(condition)}` }];
    case "recipients":
      return recipients(condition);
    case "repo":
      return [named("in")];
    case "calendar":
      return [named("in calendar")];
    case "channel":
      return [named("in Slack channel")];
    case "team":
      return [named("for Linear team")];
    case "project":
      return [named("in Linear project")];
    case "parent":
      return [named("under Notion page")];
    case "customer":
      return [named("for Stripe customer")];
    case "currency":
      return [named("in")];
    case "kind":
      if (listed(condition, (k) => k) === "read") return [{ pre: "(reads only)" }];
      return [spelledOut];
    case "checks":
      return [{ pre: "once the pull request's required checks pass" }];
    case "persistence": {
      const value = pinned(condition);
      if (value === false)
        return [
          { pre: "(leaving out anything that keeps acting on its own, like a forwarding filter)" },
        ];
      if (value === true)
        return [{ pre: "(only what keeps acting on its own, like a forwarding filter)" }];
      return [spelledOut];
    }
    case "external": {
      const value = pinned(condition);
      if (value === true) return [{ pre: "in channels shared with people outside your workspace" }];
      if (value === false) return [{ pre: "only in channels inside your workspace" }];
      return [spelledOut];
    }
    case "amount":
      if (isOps(condition) && Object.keys(condition).length === 1 && "max" in condition) {
        return [{ pre: `of at most ${String(condition["max"])}` }];
      }
      return [{ when: `the amount ${spelled(condition)}` }];
    case "items": {
      const items = condition as { over?: unknown; per?: unknown };
      return [{ when: `that's more than ${String(items.over)}${span(items.per)}` }];
    }
    default:
      return [spelledOut];
  }
}

/** The value a condition pins: the value itself, or what its `equals` names. */
function pinned(condition: Condition): unknown {
  if (isOps(condition)) return condition["equals"];
  return condition;
}

function span(per: unknown): string {
  if (per === "hour") return " in an hour";
  if (per === "run") return " in one script";
  return " in one call";
}

/** "any of your agents" starts a sentence capitalized; an agent's own name stays as it is. */
function capital(who: string): string {
  if (who === "any of your agents") return "Any of your agents";
  return who;
}

/** A rule's `match` or a hide entry's `email`, or nothing to match when it isn't a mapping. */
function mapping(value: unknown): Record<string, Condition> {
  if (isOps(value)) return value;
  return {};
}

function watchNote(watch: unknown): string {
  if (watch === true) return " (watch only: heel logs it and decides as if it weren't there)";
  return "";
}

/** Pure: one rule as a sentence an owner reads before adding it. */
export function ruleInWords(rule: Record<string, unknown>): string {
  const match = mapping(rule["match"]);
  const used = new Set<string>();
  const agent = listedKey(match["agent"], (a) => a);
  if (agent !== null) used.add("agent");
  const who = agent ?? "any of your agents";
  const action = doing(match);
  for (const key of action.used) used.add(key);
  const place = where(match);
  for (const key of place.used) used.add(key);
  const rest = Object.keys(match)
    .filter((key) => !used.has(key))
    .flatMap((key) => clauses(key, match[key]));
  const pre = rest.filter((c) => "pre" in c).map((c) => c.pre);
  const when = rest.filter((c) => "when" in c).map((c) => c.when);
  const parts = [`${action.what}${place.text}`];
  if (pre.length > 0) parts.push(pre.join(" "));
  if (when.length > 0) parts.push(`when ${both(when)}`);
  const body = parts.join(" ");
  const watch = watchNote(rule["watch"]);
  switch (rule["then"]) {
    case "allow":
      if (rest.length === 0) return `${capital(who)} may ${body} without asking you.${watch}`;
      return `${capital(who)} may ${body}, without asking you.${watch}`;
    case "deny":
      return `${capital(who)} can't ${body}: heel refuses it.${watch}`;
    default:
      return `heel asks you before ${who} can ${body}.${watch}`;
  }
}

const LOOKS_LIKE_WORDS: Readonly<Record<string, string>> = {
  password_reset: "a password reset",
  login_code: "a login code",
};

function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return [value];
}

/** Pure: one hide entry as a sentence. Hiding only ever takes email away from agents. */
export function hideInWords(entry: Record<string, unknown>): string {
  const email = mapping(entry["email"]);
  const parts = Object.entries(email).map(([key, condition]) => {
    switch (key) {
      case "from": {
        const plain = listed(condition, (a) => a);
        if (plain !== null) return `from ${plain}`;
        if (isOps(condition) && Array.isArray(condition["any_domain_in"])) {
          return `from anyone at ${either(condition["any_domain_in"].map(String))}`;
        }
        return `when the sender ${spelled(condition)}`;
      }
      case "to": {
        const plain = listed(condition, (a) => a);
        if (plain === null) return `when the recipients ${spelled(condition)}`;
        return `sent to ${plain}`;
      }
      case "subject":
        return `whose subject ${spelled(condition)}`;
      case "labels": {
        const plain = listed(condition, (l) => l);
        if (plain === null) return `when labels ${spelled(condition)}`;
        return `labelled ${plain}`;
      }
      case "looks_like": {
        const kinds = asList(condition).map((k) => LOOKS_LIKE_WORDS[String(k)] ?? String(k));
        return `that looks like ${either(kinds)}`;
      }
      default:
        return `when ${key} ${spelled(condition)}`;
    }
  });
  return `Hide email ${both(parts)} from every agent.`;
}
