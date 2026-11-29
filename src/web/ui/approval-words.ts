import type { RuleRef } from "../../core/call.ts";
import type { ApprovalRequestView } from "./approval-request.ts";
import { plural } from "./format.ts";
import { groupByDomain, homeDomain } from "./mail-domains.ts";
import { actionPhrase, headline, middle } from "./summary.ts";

export const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The page's one sentence: what will happen, where. Built from the stored
 * call, never from the agent's words. Long names are cut in the middle here
 * only; the content below shows them whole.
 */
export function askSentence(request: ApprovalRequestView): string {
  const place = middle(request.account);
  const email = request.email;
  if (email !== null) {
    if (request.action === "email.draft") return `Save an email draft in ${place}`;
    const everyone = [...new Set([...email.to, ...email.cc, ...email.bcc])];
    return `${cap(actionPhrase(request.action, request.tool))} to ${who(everyone)} from ${place}`;
  }
  const said = headline(request);
  return `${cap(said.action)} ${said.preposition} ${middle(said.place)}${said.rest}`;
}

/** One recipient by address, or how many people. */
function who(everyone: readonly string[]): string {
  if (everyone.length === 1) return middle(everyone[0] ?? "");
  return `${everyone.length} people`;
}

function people(n: number): string {
  if (n === 1) return "1 person";
  return `${n} people`;
}

/** A rule's name in words: `everything-else-asks` reads as ‘everything else asks’. */
export function ruleWords(rule: RuleRef): string {
  if (rule.name === null) return "An unnamed rule";
  return `‘${rule.name.replace(/[-_]+/g, " ")}’`;
}

/**
 * The single biggest risk in the call, as one plain line above the content.
 * Built only from the stored call heel will run (never the agent's words),
 * and null when nothing stands out. A draft sends nothing, so it has none.
 */
export function biggestRisk(request: ApprovalRequestView): string | null {
  if (request.email !== null) {
    if (request.action === "email.draft") return null;
    const email = request.email;
    const home = homeDomain(email.from);
    const all = [...email.to, ...email.cc, ...email.bcc];
    const outside = groupByDomain(all, home).filter((g) => g.outside);
    if (outside.length > 0) {
      const count = outside.reduce((n, g) => n + g.addresses.length, 0);
      const domains = outside.map((g) => g.domain || "an address with no domain").join(", ");
      return `Goes to ${people(count)} outside your domain (${domains}).`;
    }
    if (email.bcc.length > 0) {
      return `Also goes to ${plural(email.bcc.length, "hidden recipient")} (Bcc).`;
    }
    return null;
  }
  if (request.merge !== null) {
    const base = request.merge.base;
    if (base !== null && /^(main|master|production|prod|release)$/i.test(base)) {
      return `Merges into ${base} in ${request.merge.repo}.`;
    }
    return null;
  }
  if (request.http) {
    if (request.http.method.toUpperCase() === "DELETE") {
      return `Deletes ${request.http.path} on ${request.account}.`;
    }
  }
  return null;
}
