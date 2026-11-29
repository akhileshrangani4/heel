import { describe, expect, it } from "vitest";
import { learnRules } from "../../src/core/learning.ts";
import { OWNER, ruleSet } from "../rules/helpers.ts";
import { type CallOverrides, decided, NOW, RULES, THRESHOLD } from "./learning-calls.ts";

describe("learning from what you approve (2.10)", () => {
  it("never suggests an allow that would cover a call you denied", () => {
    const set = ruleSet({ owner: RULES });
    const calls = [...decided(set, 6), ...decided(set, 1, { decision: "denied" })];
    expect(learnRules(calls, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW })).toEqual(
      [],
    );
  });

  it("keeps sends to the domains they went to, and drops the allow if a denied send fits", () => {
    const set = ruleSet({ owner: RULES });
    const send = {
      account: "gmail",
      provider: "gmail",
      tool: "send_email",
      action: "email.send",
      repo: undefined,
      recipients: ["ann@work.com"],
    } satisfies CallOverrides;
    const sends = decided(set, 5, { call: send });
    const [learned] = learnRules(sends, {
      owner: OWNER,
      rules: set,
      threshold: THRESHOLD,
      now: NOW,
    });
    expect(learned?.rule.match["recipients"]).toEqual({ equals: ["ann@work.com"] });
    expect(learned?.evidence).toMatch(/all to ann@work\.com$/);

    // A denied send to gmail.com is outside it; one to work.com isn't.
    const elsewhere = decided(set, 1, {
      decision: "denied",
      call: { ...send, recipients: ["x@gmail.com"] },
    });
    expect(
      learnRules([...sends, ...elsewhere], {
        owner: OWNER,
        rules: set,
        threshold: THRESHOLD,
        now: NOW,
      }),
    ).toHaveLength(1);
    const inside = decided(set, 1, { decision: "denied", call: send });
    expect(
      learnRules([...sends, ...inside], {
        owner: OWNER,
        rules: set,
        threshold: THRESHOLD,
        now: NOW,
      }),
    ).toEqual([]);
  });

  it("doesn't suggest an allow with nothing to narrow it (any arguments), but does a deny", () => {
    const set = ruleSet({ owner: RULES });
    const refund = {
      account: "stripe",
      provider: "stripe",
      tool: "refund",
      action: "stripe.refund",
      repo: undefined,
    } satisfies CallOverrides;
    expect(
      learnRules(decided(set, 5, { call: refund }), {
        owner: OWNER,
        rules: set,
        threshold: THRESHOLD,
        now: NOW,
      }),
    ).toEqual([]);
    const [deny] = learnRules(decided(set, 5, { call: refund, decision: "denied" }), {
      owner: OWNER,
      rules: set,
      threshold: THRESHOLD,
      now: NOW,
    });
    expect(deny?.rule).toEqual({
      match: {
        agent: "claude-code",
        account: "stripe",
        action: "stripe.refund",
        tool: "refund",
        persistence: false,
      },
      // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
      then: "deny",
    });
    expect(deny?.evidence).toMatch(/^denied 5 times/);
  });

  it("skips what the rule that asked guards with a count or a state check, or a rule that's gone", () => {
    const counted = ruleSet({
      owner: `rules:
  - match: { action: github.issue.create, items: { over: 3, per: hour } }
    then: ask
  - match: {}
    then: ask
`,
    });
    const calls = decided(counted, 5).map((d) => ({
      ...d,
      askedBy: counted.owners.get(OWNER)?.rules[0] ?? null,
    }));
    expect(
      learnRules(calls, { owner: OWNER, rules: counted, threshold: THRESHOLD, now: NOW }),
    ).toEqual([]);
    const set = ruleSet({ owner: RULES });
    const gone = decided(set, 5).map((d) => ({ ...d, askedBy: null }));
    expect(learnRules(gone, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW })).toEqual(
      [],
    );
  });

  it("keeps the rule that asked's conditions and goes right before it", () => {
    const set = ruleSet({
      owner: `rules:
  - match: { action: github.issue.create, args.labels: { one_of: [bug] } }
    then: ask
  - match: {}
    then: ask
`,
    });
    const asker = set.owners.get(OWNER)?.rules[0];
    if (asker === undefined) throw new Error("no rule");
    const calls = decided(set, 5, { call: { args: { labels: ["bug"] } } }).map((d) => ({
      ...d,
      askedBy: asker,
    }));
    const [learned] = learnRules(calls, {
      owner: OWNER,
      rules: set,
      threshold: THRESHOLD,
      now: NOW,
    });
    expect(learned?.before).toBe(asker.hash);
    expect(learned?.rule.match).toEqual({
      "args.labels": { one_of: ["bug"] },
      action: "github.issue.create",
      agent: "claude-code",
      account: "github",
      tool: "create_issue",
      persistence: false,
      repo: "acme/web",
    });
  });

  it("allows events with no one invited only as events with no one invited", () => {
    const set = ruleSet({ owner: RULES });
    const event = {
      account: "gcal",
      provider: "gcal",
      tool: "create_event",
      action: "calendar.event.create",
      repo: undefined,
      calendar: "me@x.com",
      recipients: [],
    } satisfies CallOverrides;
    const [learned] = learnRules(decided(set, 5, { call: event }), {
      owner: OWNER,
      rules: set,
      threshold: THRESHOLD,
      now: NOW,
    });
    expect(learned?.rule.match["recipients"]).toEqual({ max: 0 });
    expect(learned?.evidence).toMatch(/with no one invited or addressed$/);
    // Events that did invite someone are another group: 4 plain and 1 with a guest earn nothing.
    const mixed = [
      ...decided(set, 4, { call: event }),
      ...decided(set, 1, { call: { ...event, recipients: ["x@evil.com"] } }),
    ];
    expect(learnRules(mixed, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW })).toEqual(
      [],
    );
  });

  it("doesn't let one approval to another domain widen the rest, and names personal addresses", () => {
    const set = ruleSet({ owner: RULES });
    const send = {
      account: "gmail",
      provider: "gmail",
      tool: "send_email",
      action: "email.send",
      repo: undefined,
      recipients: ["boss@work.com"],
    } satisfies CallOverrides;
    const mixed = [
      ...decided(set, 4, { call: send }),
      ...decided(set, 1, { call: { ...send, recipients: ["friend@gmail.com"] } }),
    ];
    expect(learnRules(mixed, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW })).toEqual(
      [],
    );
    const [personal] = learnRules(
      decided(set, 5, { call: { ...send, recipients: ["friend@gmail.com"] } }),
      { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW },
    );
    expect(personal?.rule.match["recipients"]).toEqual({ equals: ["friend@gmail.com"] });
  });

  it("gives the same kind key whatever the recipients, so a dismissal holds", () => {
    const set = ruleSet({ owner: RULES });
    const send = {
      account: "gmail",
      provider: "gmail",
      tool: "send_email",
      action: "email.send",
      repo: undefined,
    } satisfies CallOverrides;
    const learn = (to: string) =>
      learnRules(decided(set, 5, { call: { ...send, recipients: [to] } }), {
        owner: OWNER,
        rules: set,
        threshold: THRESHOLD,
        now: NOW,
      })[0];
    const a = learn("x@work.com");
    const b = learn("y@corp.io");
    expect(a?.key).not.toBe(b?.key);
    expect(a?.kindKey).toBe(b?.kindKey);
  });

  it("never learns from calls that outlive heel, and a suggestion for sends doesn't cover a forward", () => {
    const set = ruleSet({ owner: RULES });
    const filter = {
      account: "gmail",
      provider: "gmail",
      tool: "create_filter",
      action: "email.send",
      repo: undefined,
      recipients: ["bob@work.com"],
      persistence: true,
    } satisfies CallOverrides;
    expect(
      learnRules(decided(set, 5, { call: filter }), {
        owner: OWNER,
        rules: set,
        threshold: THRESHOLD,
        now: NOW,
      }),
    ).toEqual([]);

    const [send] = learnRules(
      decided(set, 5, { call: { ...filter, tool: "send_email", persistence: undefined } }),
      { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW },
    );
    expect(send?.rule.match["persistence"]).toBe(false);
  });
});
