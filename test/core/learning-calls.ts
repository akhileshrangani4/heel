import type { Call } from "../../src/core/call.ts";
import type { DecidedCall } from "../../src/core/learning.ts";
import type { RuleSet } from "../../src/core/rules/evaluate.ts";
import { OWNER } from "../rules/helpers.ts";

/**
 * Roadmap 2.10 (Avi, Nov 20 and 22): 5 decisions on at least 2 days make a
 * suggestion; a suggested rule names its agent and is never wider than
 * what was decided.
 */

export const RULES = `rules:
  - name: reads
    match: { kind: read }
    then: allow
  - name: everything-else-asks
    match: {}
    then: ask
`;

export const NOW = new Date("2026-11-22T12:00:00Z");
export const THRESHOLD = { decisions: 5, days: 2 };

function askedBy(set: RuleSet) {
  const rule = set.owners.get(OWNER)?.rules.find((r) => r.decision === "ask");
  if (rule === undefined) throw new Error("no ask rule");
  return rule;
}

export type CallOverrides = { [K in keyof Call]?: Call[K] | undefined };

/** A call; an override of `undefined` leaves that field out. */
function call(overrides: CallOverrides = {}): Call {
  const full = {
    orgId: "org",
    agentId: "agt_bot",
    ownerId: "usr_alice",
    surface: "mcp",
    account: "github",
    provider: "github",
    tool: "create_issue",
    action: "github.issue.create",
    kind: "write",
    repo: "acme/web",
    args: { repo: "acme/web", title: "x" },
    items: 1,
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(full).filter(([, v]) => v !== undefined),
  ) as unknown as Call;
}

/** `n` decisions, one every `hoursApart` hours back from NOW. */
export function decided(
  set: RuleSet,
  n: number,
  opts: { decision?: "approved" | "denied"; hoursApart?: number; call?: CallOverrides } = {},
): DecidedCall[] {
  return Array.from({ length: n }, (_, i) => ({
    agentName: "claude-code",
    decision: opts.decision ?? "approved",
    at: new Date(NOW.getTime() - (i + 1) * (opts.hoursApart ?? 12) * 3600_000),
    call: call(opts.call),
    askedBy: askedBy(set),
  }));
}
