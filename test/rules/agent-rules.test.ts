import { describe, expect, it } from "vitest";
import { renameEffect, rulesNamingAgent } from "../../src/core/rules/agent-rules.ts";
import { LOCAL_OWNER_NAME } from "../../src/store/install.ts";
import { compileRules } from "../helpers/pipeline.ts";

describe("which rules a rename moves an agent out of and into", () => {
  const set = compileRules({
    org: "rules:\n  - match: { agent: { one_of: [old-bot, x] } }\n    then: deny\n",
    owner:
      "rules:\n" +
      "  - match: { agent: { matches: '.*-bot' }, account: gmail }\n    then: ask\n" +
      "  - match: { agent: mbp16 }\n    then: allow\n" +
      "  - match: { account: gmail }\n    then: allow\n",
  });

  it("counts the org's and the owner's rules by their agent condition only", () => {
    expect(rulesNamingAgent(set, LOCAL_OWNER_NAME, "old-bot")).toBe(2);
    expect(renameEffect(set, LOCAL_OWNER_NAME, "old-bot", "mbp16")).toEqual({ stop: 2, start: 1 });
  });

  it("doesn't count a rule whose pattern matches both names", () => {
    expect(renameEffect(set, LOCAL_OWNER_NAME, "old-bot", "new-bot")).toEqual({
      stop: 1,
      start: 0,
    });
  });

  it("reads another owner's file as none, and no rules as none", () => {
    expect(rulesNamingAgent(set, "sam", "old-bot")).toBe(1);
    expect(renameEffect(null, LOCAL_OWNER_NAME, "a", "b")).toEqual({ stop: 0, start: 0 });
  });
});
