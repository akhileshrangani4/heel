import type { Coverage } from "../../requests/coverage.ts";
import { pageFold } from "./approval-shell.ts";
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
  /** The agent's own words on why, shown as its claim. */
  reason: string | null;
  /** The file they go into, relative to heel's home: `rules/alice.yaml`. */
  file: string;
  /** Each rule as heel writes it and in words; `namesThis` when it names the requested account. */
  rules: readonly { yaml: string; words: string; why: string | null; namesThis: boolean }[];
  hide: readonly { yaml: string; words: string; why: string | null }[];
  /** `stored` as heel would store it (symlinks followed), or null when it can't be added. */
  workdirs: readonly { path: string; stored: string | null; why: string | null }[];
  expiresAt: Date;
  /** What adding them does now, with the account's coverage once they're in; or why it can't. */
  effect:
    | { ok: true; sha: string; existing: number; diff: string; coverage: Coverage }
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

function whyLine(why: string | null): Html | "" {
  if (why === null) return "";
  return html`<p class="req-reason"><span class="muted">The agent says:</span> ${why}</p>`;
}

function ruleList(label: string, items: WithRulesProps["rules"] | WithRulesProps["hide"]): Html {
  return html`<ul class="ap-items" aria-label="${label}">
    ${items.map((r) => html`<li><p class="rule-words">${r.words}</p>${whyLine(r.why)}<pre class="mono">${r.yaml}</pre></li>`)}
  </ul>`;
}

/** Where the rules go, and what that means for the rules already in the file. */
function placement(props: WithRulesProps): Html | "" {
  if (!props.effect.ok || props.rules.length === 0) return "";
  if (props.effect.existing === 0) {
    return html`<p class="ap-note">${props.file} has no rules yet, so these become its first.</p>`;
  }
  return html`<p class="ap-note">
    They go first in ${props.file}, before your ${plural(props.effect.existing, "rule")}. The first
    rule that matches decides.
  </p>`;
}

function theseRules(n: number): string {
  if (n === 1) return "this rule";
  return `these ${String(n)} rules`;
}

function otherAccounts(props: WithRulesProps, alias: string): Html | "" {
  const others = props.rules.filter((r) => !r.namesThis);
  if (others.length === 0) return "";
  return html`<h3 class="ap-sub">For other accounts</h3>
    <p class="ap-note">
      The same passkey also adds ${theseRules(others.length)}, for accounts other than ${alias}.
      When those accounts' requests come, their pages show the rules as already added.
    </p>
    ${ruleList("Rules for other accounts", others)}`;
}

function workdirList(props: WithRulesProps): Html | "" {
  if (props.workdirs.length === 0) return "";
  return html`<h3 class="ap-sub">Workdirs</h3>
    <ul class="ap-items" aria-label="Proposed workdirs">
      ${props.workdirs.map(
        (dir) => html`<li>
          <p>The agent may run commands with heel run in <code>${dir.stored ?? dir.path}</code></p>
          ${whyLine(dir.why)}
        </li>`,
      )}
    </ul>`;
}

function hideList(props: WithRulesProps): Html | "" {
  if (props.hide.length === 0) return "";
  return html`<h3 class="ap-sub">Hide entries</h3>
    <p class="ap-note">They go at the end of ${props.file}'s hide list.</p>
    ${ruleList("Proposed hide entries", props.hide)}`;
}

/** The proposal in full: rules for this account, rules for others, hide entries, workdirs. */
export function withRulesSection(props: WithRulesProps, alias: string): Html {
  const here = props.rules.filter((r) => r.namesThis);
  return html`<section class="ap-with-rules" aria-label="Rules it proposed">
    <h2 class="ap-main-title">With the rules it proposed</h2>
    ${whyLine(props.reason)}
    ${!props.effect.ok && notice("error", html`<p><strong>These rules can't be added as they are.</strong></p><p>${props.effect.message}</p>`)}
    <h3 class="ap-sub">For ${alias}</h3>
    ${ruleList("Rules for this account", here)}
    ${otherAccounts(props, alias)}${hideList(props)}${workdirList(props)}
    ${placement(props)}
    ${props.effect.ok && pageFold(`${props.file} after the change`, diffLines(props.effect.diff))}
  </section>`;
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
    label: "Approve both",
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
  };
  const rules = request.withRules;
  if (rules === null || !request.open) return plain;
  const both = bothButton(rules, request, helpId);
  if (both === "") return plain;
  const only = connectButton(request, helpId, "Connect only", "secondary");
  return {
    yes: both,
    alt: connectOnly(rules, request.coverage, only),
    help: "Your passkey confirms the connection and every rule shown, together. If either changed since you opened this page, nothing changes.",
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

/** Connecting without the rules, labelled with what the account gets then. */
function connectOnly(props: WithRulesProps, without: Coverage, button: Html | ""): Html | "" {
  if (button === "") return "";
  return html`<div class="ap-next-action">
    <p class="ap-note">
      Or connect without the rules: ${coverageSummary(without)} The rules keep waiting on
      <a href="/proposals/${encodeURIComponent(props.proposalId)}">their own page</a>. Reject turns
      down the connection only.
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
      html`<p>Added with this connection: ${link} for ${alias}, active now. If the sign-in is
        cancelled or you remove ${alias}, the rules stay; change them on
        <a href="/rules">Rules</a>.</p>`,
    );
  }
  return notice(
    "info",
    html`<p>Already added: ${link} for ${alias} from this agent's proposal, ${time(props.at)}. They're
      active, not waiting, and decide what it can do below.</p>`,
  );
}
