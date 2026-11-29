import type { ActionDecision, ActionOutcome, Coverage } from "../../requests/coverage.ts";
import { plural } from "./format.ts";
import { type Html, html } from "./html.ts";
import { badge, type Tone } from "./layout.ts";

const OUTCOME: Record<ActionOutcome, { label: string; tone: Tone | "muted" }> = {
  allow: { label: "Runs on its own", tone: "ok" },
  ask: { label: "Asks you each time", tone: "warn" },
  deny: { label: "Never runs", tone: "muted" },
  depends: { label: "Depends on the call", tone: "info" },
};
const ORDER: readonly ActionOutcome[] = ["ask", "allow", "depends", "deny"];
/** The same outcomes, short, for one badge per row (variant B). */
const SHORT: Record<ActionOutcome, string> = {
  allow: "Runs",
  ask: "Asks you",
  deny: "Never runs",
  depends: "Depends",
};

/** "merge pull request" → "Merge pull request": labels start with a capital, the rest as written. */
function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Pure: the block's one-line answer, computed from what the rules decide for each action. */
export function coverageSummary(coverage: Coverage): string {
  const actions = coverage.actions;
  if (actions.kind === "opaque") {
    switch (actions.outcome) {
      case "ask":
        return "heel can't tell reads from writes here, so every call asks you.";
      case "allow":
        return "Every call runs on its own.";
      case "deny":
        return "Every call is denied until you add a rule for it.";
      case "depends":
        return "heel can't tell reads from writes here. Your rules decide each call by what it contains.";
    }
  }
  const all = actions.actions;
  const of = (o: ActionOutcome) => all.filter((a) => a.outcome === o);
  const [allow, ask, deny, depends] = [of("allow"), of("ask"), of("deny"), of("depends")];
  const reads = all.filter((a) => a.read);
  const parts: string[] = [];
  if (allow.length === all.length) return "Everything runs on its own.";
  if (ask.length === all.length) return "Everything asks you first.";
  if (deny.length === all.length) return "Nothing can run yet: no rule covers it.";
  if (allow.length > 0) parts.push(allowSentence(allow, reads));
  if (ask.length > 0) parts.push(askSentence(allow, ask, all));
  if (depends.length > 0) {
    parts.push(`${String(depends.length)} depend on the call.`);
  }
  if (deny.length === 1) parts.push("1 never runs.");
  if (deny.length > 1) parts.push(`${String(deny.length)} never run.`);
  return parts.join(" ");
}

function allowSentence(allow: readonly ActionDecision[], reads: readonly ActionDecision[]): string {
  if (allow.length === reads.length && allow.every((a) => a.read)) return "Reads run on their own.";
  if (allow.length === 1) return "1 action runs on its own.";
  return `${String(allow.length)} actions run on their own.`;
}

function askSentence(
  allow: readonly ActionDecision[],
  ask: readonly ActionDecision[],
  all: readonly ActionDecision[],
): string {
  if (allow.length > 0 && allow.length + ask.length === all.length) {
    return "Everything else asks you.";
  }
  return `${String(ask.length)} ask you.`;
}

function actionName(action: ActionDecision): Html {
  return html`<li class="cov-action" title="${action.description}"${action.risk !== null && html` data-risk`}>
    <span>${sentence(action.label)}</span>${
      action.risk !== null &&
      html` <span class="cov-risk" title="Look twice before approving">${sentence(action.risk)}</span>`
    }
  </li>`;
}

/** Variant A: one group per outcome, with a count, risky actions first. */
export function groupsView(actions: readonly ActionDecision[]): Html {
  return html`<div class="cov-groups">
    ${ORDER.map((outcome) => {
      const these = actions
        .filter((a) => a.outcome === outcome)
        .sort((a, b) => Number(b.risk !== null) - Number(a.risk !== null));
      if (these.length === 0) return "";
      const o = OUTCOME[outcome];
      return html`<div class="cov-group" data-outcome="${outcome}">
        <h3 class="cov-group-head">
          ${badge(o.label, o.tone)} <span class="cov-count">${String(these.length)}</span>
        </h3>
        <ul class="cov-names">
          ${these.map(actionName)}
        </ul>
      </div>`;
    })}
  </div>`;
}

/** Variant B: one list, each action with its outcome, asks and risky ones first. */
export function listView(actions: readonly ActionDecision[]): Html {
  const sorted = [...actions].sort(
    (a, b) =>
      ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome) ||
      Number(b.risk !== null) - Number(a.risk !== null),
  );
  return html`<ul class="cov-list">
    ${sorted.map((a) => {
      const o = OUTCOME[a.outcome];
      return html`<li class="cov-row" data-outcome="${a.outcome}">
        <span class="cov-row-name">${sentence(a.label)}${
          a.risk !== null && html` <span class="cov-risk">${sentence(a.risk)}</span>`
        }</span>
        ${badge(SHORT[a.outcome], o.tone)}
      </li>`;
    })}
  </ul>`;
}

/** The rules that decide, with how many actions each decides: technical, so in Details › Technical. */
export function decidingRules(coverage: Coverage): Html {
  const a = coverage.actions;
  const deciding = new Map<string, number>();
  if (a.kind === "opaque") deciding.set(a.rule ?? "No rule matches, so it is denied", 1);
  else {
    for (const d of a.actions) {
      const key = d.rule ?? "No rule matches, so it is denied";
      deciding.set(key, (deciding.get(key) ?? 0) + 1);
    }
  }
  return html`<ul class="cov-rules">
    ${[...deciding].map(
      ([rule, n]) =>
        html`<li><span class="mono">${rule}</span>${
          a.kind !== "opaque" && html` <span class="muted">${plural(n, "action")}</span>`
        }</li>`,
    )}
    ${coverage.rules
      .filter((r) => r.rule.startsWith("grant "))
      .map((r) => html`<li><span class="mono">${r.rule}</span></li>`)}
  </ul>`;
}
