import type { AccountScope, Coverage } from "../../requests/coverage.ts";
import { cardReason, pageFold } from "./approval-shell.ts";
import { ceremonyButton } from "./ceremony.ts";
import { diffLines } from "./diff-lines.ts";
import { plural } from "./format.ts";
import { type Html, html } from "./html.ts";
import { notice, time } from "./layout.ts";
import { coverageSummary } from "./request-coverage.ts";

/**
 * A connection request with the agent's waiting rule proposal that names its
 * account (#257): every rule shown in full, including those for other
 * accounts, since one passkey adds them all. Presentation only; the route
 * binds the passkey to the request's hash and the proposal's sha (I-56).
 */

export interface WithRulesProps {
  proposalId: string;
  /** The agent's one line of why for the whole proposal, in its own words. */
  reason: string | null;
  /** The file they go into, relative to heel's home: `rules/alice.yaml`. */
  file: string;
  /**
   * Each rule as heel writes it and in words. `scope` is which accounts it
   * can apply to, seen from the requested one; `position` is its place in the
   * file after, from 1, since the first rule that matches decides.
   */
  rules: readonly { yaml: string; words: string; scope: AccountScope; position: number }[];
  hide: readonly { yaml: string; words: string }[];
  /** `stored` as heel would store it (symlinks followed), or null when it can't be added. */
  workdirs: readonly { path: string; stored: string | null }[];
  expiresAt: Date;
  /** What adding them does now, with the account's coverage once they're in; or why it can't. */
  effect:
    | { ok: true; sha: string; diff: string; coverage: Coverage }
    | { ok: false; code: string; message: string };
}

/** Rules from this agent's proposal that already decide calls on the account. */
export interface ActiveRulesProps {
  proposalId: string;
  /** How many of its rules name this account, of `total`. */
  count: number;
  total: number;
  at: Date;
  /** The request it was approved with, if any; `here` when it was this one. */
  withRequest: string | null;
  here: boolean;
}

type ProposedRule = WithRulesProps["rules"][number];

/** A rule's place in the file, then what it does; a provider-wide rule says so. */
function ruleItem(rule: ProposedRule, service: string): Html {
  const wide =
    rule.scope === "provider" &&
    html`<span class="badge" data-tone="warn">All your ${service} accounts</span>`;
  return html`<li>
    <p class="rule-words"><span class="rule-pos">#${String(rule.position)}</span> ${rule.words}</p>
    ${wide}<pre class="mono">${rule.yaml}</pre>
  </li>`;
}

/** One group of rules under a short heading; nothing when it has none. */
function ruleGroup(title: string, rules: readonly ProposedRule[], service: string): Html | "" {
  if (rules.length === 0) return "";
  return html`<h3 class="ap-sub">${title}</h3>
    <ul class="ap-items" aria-label="${title}">
      ${rules.map((r) => ruleItem(r, service))}
    </ul>`;
}

function workdirList(props: WithRulesProps): Html | "" {
  if (props.workdirs.length === 0) return "";
  return html`<h3 class="ap-sub">Workdirs</h3>
    <ul class="ap-items" aria-label="Workdirs">
      ${props.workdirs.map((dir) => html`<li><p>heel run in <code>${dir.stored ?? dir.path}</code></p></li>`)}
    </ul>`;
}

function hideList(props: WithRulesProps): Html | "" {
  if (props.hide.length === 0) return "";
  return html`<h3 class="ap-sub">Hide entries</h3>
    <ul class="ap-items" aria-label="Hide entries">
      ${props.hide.map((h) => html`<li><p class="rule-words">${h.words}</p><pre class="mono">${h.yaml}</pre></li>`)}
    </ul>`;
}

/** The rules that name this account, then those for every account, then the others. */
function grouped(rules: WithRulesProps["rules"]) {
  return {
    here: rules.filter((r) => r.scope === "this" || r.scope === "provider"),
    every: rules.filter((r) => r.scope === "every"),
    others: rules.filter((r) => r.scope === "other"),
  };
}

/**
 * The proposal in full (I-57): rules for this account, for every account,
 * for other accounts, each numbered by its place in the file; then hide
 * entries, workdirs and the file's diff.
 */
export function withRulesSection(props: WithRulesProps, service: string): Html {
  const { here, every, others } = grouped(props.rules);
  return html`<section class="ap-with-rules" aria-label="Proposed rules">
    <h2 class="ap-main-title">Proposed rules</h2>
    ${props.reason !== null && cardReason(props.reason)}
    ${!props.effect.ok && notice("error", html`<p>${props.effect.message}</p>`)}
    <p class="ap-note">#n: place in ${props.file}. First match wins.</p>
    ${ruleGroup("This account", here, service)}${ruleGroup("All accounts", every, service)}
    ${ruleGroup("Other accounts", others, service)}${hideList(props)}${workdirList(props)}
    ${props.effect.ok && pageFold(`${props.file} after`, diffLines(props.effect.diff))}
  </section>`;
}

function hideEntries(n: number): string {
  if (n === 1) return "1 hide entry";
  return `${String(n)} hide entries`;
}

/** "Adds 3 rules, 1 for all accounts, 1 for other accounts.": what the one passkey adds. */
export function addsLine(props: WithRulesProps): string {
  const { every, others } = grouped(props.rules);
  const parts = [`Adds ${plural(props.rules.length, "rule")}`];
  if (every.length > 0) parts.push(`${String(every.length)} for all accounts`);
  if (others.length > 0) parts.push(`${String(others.length)} for other accounts`);
  if (props.hide.length > 0) parts.push(hideEntries(props.hide.length));
  if (props.workdirs.length > 0) parts.push(plural(props.workdirs.length, "workdir"));
  return `${parts.join(", ")}.`;
}

/** The approve-both button: signs the request's hash and the proposal's sha together. */
function bothButton(
  props: WithRulesProps,
  request: { id: string; hash: string; keyed: boolean },
  helpId: string,
): Html | "" {
  if (!props.effect.ok) return "";
  return ceremonyButton({
    callback: { handler: "approveConnectionWithRules" },
    intent: "connect",
    label: "Connect + add rules",
    tone: "primary",
    binding: {
      requestId: request.id,
      hash: request.hash,
      proposalId: props.proposalId,
      sha: props.effect.sha,
    },
    describedBy: helpId,
    ...(request.keyed && { optionsFrom: "request-key" }),
  });
}

/** The request as its decide buttons need it. */
interface Decidable {
  id: string;
  /** Binds the passkey to exactly what's shown. */
  hash: string;
  /** False while there is a problem: then nothing can be connected. */
  open: boolean;
  /** The service takes a pasted key, which rides with the passkey. */
  keyed: boolean;
  withRules: WithRulesProps | null;
  /** What the account gets without the proposed rules. */
  coverage: Coverage;
}

/**
 * Connect it, or with the agent's proposal waiting: connect and add the
 * rules under one passkey, with connecting alone offered below.
 */
export function decideButtons(request: Decidable, helpId: string) {
  const plain = {
    yes: connectButton(request, helpId, "Connect it", "primary"),
    alt: "" as const,
    help: "Your passkey confirms it. Nothing is connected or contacted until then.",
    showHelp: false,
  };
  const rules = request.withRules;
  if (rules === null || !request.open) return plain;
  const both = bothButton(rules, request, helpId);
  if (both === "") return plain;
  const only = connectButton(request, helpId, "Connect only", "secondary");
  return {
    yes: both,
    alt: connectOnly(rules, request.coverage, only),
    help: addsLine(rules),
    showHelp: true,
  };
}

/** Nothing to connect while there is a problem. */
function connectButton(
  request: Decidable,
  helpId: string,
  label: string,
  tone: "primary" | "secondary",
): Html | "" {
  if (!request.open) return "";
  return ceremonyButton({
    callback: { handler: "approveConnection" },
    intent: "connect",
    label,
    tone,
    binding: { requestId: request.id, hash: request.hash },
    describedBy: helpId,
    ...(request.keyed && { optionsFrom: "request-key" }),
  });
}

/** Connecting without the rules, with what the account gets then. */
function connectOnly(props: WithRulesProps, without: Coverage, button: Html | ""): Html | "" {
  if (button === "") return "";
  return html`<div class="ap-next-action">
    <p class="ap-note">
      Without the rules: ${coverageSummary(without)} They wait on
      <a href="/proposals/${encodeURIComponent(props.proposalId)}">their own page</a>.
    </p>
    ${button}
  </div>`;
}

/** Rules already added from this agent's proposal, said plainly on the request's page. */
export function activeRulesNote(props: ActiveRulesProps | null, alias: string): Html | "" {
  if (props === null) return "";
  const link = html`<a href="/proposals/${encodeURIComponent(props.proposalId)}">${plural(props.count, "rule")}</a>`;
  if (props.here) {
    return notice(
      "info",
      html`<p>Added with it: ${link}, active now. They stay if ${alias} is removed.</p>`,
    );
  }
  return notice("info", html`<p>Already added ${time(props.at)}: ${link}, active now.</p>`);
}
