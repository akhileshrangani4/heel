import { describe, expect, it } from "vitest";
import { type DecidedCall, learnRules, MAX_LEARNED } from "../../src/core/learning.ts";
import { OWNER, ruleSet } from "../rules/helpers.ts";
import { decided, NOW, RULES, THRESHOLD } from "./learning-calls.ts";

describe("learning from what you approve (2.10)", () => {
  it("suggests an allow for the agent, account, action and repo after 5 approvals on 2 days", () => {
    const set = ruleSet({ owner: RULES });
    const [learned, ...rest] = learnRules(decided(set, 5), {
      owner: OWNER,
      rules: set,
      threshold: THRESHOLD,
      now: NOW,
    });
    expect(rest).toEqual([]);
    expect(learned?.rule).toEqual({
      match: {
        agent: "claude-code",
        account: "github",
        action: "github.issue.create",
        tool: "create_issue",
        persistence: false,
        repo: "acme/web",
      },
      // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
      then: "allow",
    });
    expect(learned?.evidence).toMatch(
      /^approved 5 times on 3 days since Nov 20, all in acme\/web$/,
    );
  });

  it("needs the decisions spread over enough days, so one burst earns nothing", () => {
    const set = ruleSet({ owner: RULES });
    const burst = decided(set, 8, { hoursApart: 0.1 });
    expect(learnRules(burst, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW })).toEqual(
      [],
    );
    expect(
      learnRules(decided(set, 4), { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW }),
    ).toEqual([]);
  });

  it("counts days in UTC, so two approvals either side of midnight are two days", () => {
    const set = ruleSet({ owner: RULES });
    const at = (iso: string): DecidedCall => ({
      ...(decided(set, 1)[0] as DecidedCall),
      at: new Date(iso),
    });
    const calls = [
      at("2026-11-21T23:50:00Z"),
      at("2026-11-21T23:55:00Z"),
      at("2026-11-22T00:05:00Z"),
      at("2026-11-22T00:10:00Z"),
      at("2026-11-22T00:15:00Z"),
    ];
    expect(
      learnRules(calls, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW }),
    ).toHaveLength(1);
    const sameDay = calls.map((c) => ({ ...c, at: new Date("2026-11-22T01:00:00Z") }));
    expect(
      learnRules(sameDay, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW }),
    ).toEqual([]);
  });

  it("forgets decisions older than 30 days", () => {
    const set = ruleSet({ owner: RULES });
    const old = decided(set, 5).map((d) => ({
      ...d,
      at: new Date(d.at.getTime() - 31 * 86400_000),
    }));
    expect(learnRules(old, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW })).toEqual(
      [],
    );
  });

  it("keeps each agent's decisions to that agent", () => {
    const set = ruleSet({ owner: RULES });
    const mine = decided(set, 3);
    const other = decided(set, 3).map((d) => ({
      ...d,
      agentName: "inbox-bot",
      call: { ...d.call, agentId: "agt_other" },
    }));
    expect(
      learnRules([...mine, ...other], { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW }),
    ).toEqual([]);
  });

  it("drops what your rules already decide, what you dismissed, and keeps to a few", () => {
    const set = ruleSet({ owner: RULES });
    const covered = ruleSet({
      owner: `rules:\n  - match: { action: github.issue.create }\n    then: allow\n${RULES.slice("rules:\n".length)}`,
    });
    expect(
      learnRules(decided(set, 5), { owner: OWNER, rules: covered, threshold: THRESHOLD, now: NOW }),
    ).toEqual([]);

    const [learned] = learnRules(decided(set, 5), {
      owner: OWNER,
      rules: set,
      threshold: THRESHOLD,
      now: NOW,
    });
    expect(
      learnRules(decided(set, 5), {
        owner: OWNER,
        rules: set,
        threshold: THRESHOLD,
        now: NOW,
        skip: new Set([learned?.kindKey ?? ""]),
      }),
    ).toEqual([]);

    const many = Array.from({ length: 8 }, (_, i) =>
      decided(set, 5, { call: { repo: `acme/r${i}` } }),
    ).flat();
    expect(
      learnRules(many, { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW }),
    ).toHaveLength(MAX_LEARNED);
  });

  it("doesn't suggest a deny while a standing approval lets those calls through", () => {
    const set = ruleSet({ owner: RULES });
    const calls = decided(set, 5, { decision: "denied" });
    const input = { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW };
    expect(learnRules(calls, input)).toHaveLength(1);
    expect(learnRules(calls, { ...input, standing: () => true })).toEqual([]);
  });

  it("keeps one agent's suggestions from crowding out another's, when asked for one agent", () => {
    const set = ruleSet({ owner: RULES });
    const busy = Array.from({ length: MAX_LEARNED }, (_, i) =>
      decided(set, 6, { call: { repo: `acme/r${i}` } }),
    ).flat();
    const other = decided(set, 5, { call: { agentId: "agt_other", repo: "acme/other" } }).map(
      (d) => ({
        ...d,
        agentName: "other-bot",
      }),
    );
    const input = { owner: OWNER, rules: set, threshold: THRESHOLD, now: NOW };
    expect(learnRules([...busy, ...other], input).some((l) => l.agentId === "agt_other")).toBe(
      false,
    );
    const [mine] = learnRules([...busy, ...other], { ...input, agentId: "agt_other" });
    expect(mine?.agentName).toBe("other-bot");
    // An agent may see only what heel drew from its own calls, never the asking rule's conditions.
    expect(Object.keys(mine?.own ?? {}).sort()).toEqual(
      ["account", "action", "agent", "persistence", "repo", "tool"].sort(),
    );
  });
});
