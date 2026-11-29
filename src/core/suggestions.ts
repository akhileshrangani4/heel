import { domainOf, normalizeAddress } from "./rules/address.ts";

/**
 * Rule suggestions from recorded traffic. After shadow or record mode, heel groups the calls the rules would have
 * stopped by account and action (or tool, for a passthrough), and drafts an
 * owner rule for each group. A suggestion is only text: a person reads it,
 * edits it, and adds it to their rules file themselves. Pure.
 */

export interface StoppedCall {
  account: string;
  action: string | null;
  tool: string;
  args: unknown;
}

export interface Suggestion {
  account: string;
  /** The action, or the tool when the call had none. */
  subject: string;
  /** How many recorded calls it covers. */
  seen: number;
  /** For email.send: every recipient domain the recorded calls used. */
  domains: string[];
  /** A rule to paste into an owner rules file, as YAML. */
  yaml: string;
}

const RECIPIENT_KEYS = ["to", "cc", "bcc"] as const;

function recipientDomains(args: unknown): string[] {
  if (typeof args !== "object" || args === null) return [];
  const domains: string[] = [];
  for (const key of RECIPIENT_KEYS) {
    const value = (args as Record<string, unknown>)[key];
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      if (typeof entry !== "string") continue;
      const address = normalizeAddress(entry);
      if (address !== null) domains.push(domainOf(address));
    }
  }
  return domains;
}

function quote(value: string): string {
  if (/^[A-Za-z0-9_.:/-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function subjectCondition(byAction: boolean, subject: string): string {
  if (byAction) return `action: ${quote(subject)}`;
  return `tool: ${quote(subject)}`;
}

/** Sending mail stays an ask; anything else seen is suggested as allowed. */
function suggestedDecision(subject: string): "ask" | "allow" {
  if (subject === "email.send") return "ask";
  return "allow";
}

/** Groups stopped calls into suggestions, most-seen first, at most `limit`. */
export function suggestRules(calls: readonly StoppedCall[], limit = 20): Suggestion[] {
  const groups = new Map<
    string,
    { account: string; subject: string; byAction: boolean; seen: number; domains: Set<string> }
  >();
  for (const call of calls) {
    const byAction = call.action !== null;
    const subject = call.action ?? call.tool;
    const key = `${call.account}\u0000${byAction}\u0000${subject}`;
    const group = groups.get(key) ?? {
      account: call.account,
      subject,
      byAction,
      seen: 0,
      domains: new Set(),
    };
    group.seen += 1;
    if (subject === "email.send") for (const d of recipientDomains(call.args)) group.domains.add(d);
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => b.seen - a.seen || a.subject.localeCompare(b.subject))
    .slice(0, limit)
    .map((g) => {
      const domains = [...g.domains].sort();
      const match = [`account: ${quote(g.account)}`, subjectCondition(g.byAction, g.subject)];
      if (domains.length > 0) {
        match.push(`recipients: { all_domain_in: [${domains.map(quote).join(", ")}] }`);
      }
      return {
        account: g.account,
        subject: g.subject,
        seen: g.seen,
        domains,
        yaml: `- match: { ${match.join(", ")} }\n  then: ${suggestedDecision(g.subject)}  # seen ${g.seen} times`,
      };
    });
}
