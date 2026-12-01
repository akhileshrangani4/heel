import { describe, expect, it } from "vitest";
import { type ListedTools, toolNameWarnings } from "../../src/core/rules/tool-names.ts";
import { compileRules, OWNER_FILE, oneRule } from "../helpers/pipeline.ts";

/** #395: a rule naming a tool its MCP account doesn't have never matches; heel says so. */
const RAILWAY: ListedTools = {
  alias: "railway",
  provider: "mcp:railway",
  tools: ["list-projects", "get-bucket-credentials", "deploy"],
};

const warningsFor = (match: string, accounts: readonly ListedTools[] = [RAILWAY]) =>
  toolNameWarnings(compileRules({ owner: oneRule(match) }), accounts);

describe("rules naming an MCP tool the account doesn't have", () => {
  it("are warned about, with the server's spelling of the stub name", () => {
    expect(warningsFor("{ account: railway, tool: list_projects }")).toEqual([
      `${OWNER_FILE}:2: railway has no tool "list_projects", so this rule never matches. Did you mean "list-projects"?`,
    ]);
  });

  it("suggest a near miss when no tool has the same stub name", () => {
    expect(warningsFor("{ account: railway, tool: deplyo }")).toEqual([
      `${OWNER_FILE}:2: railway has no tool "deplyo", so this rule never matches. Did you mean "deploy"?`,
    ]);
  });

  it("list every tool a stub name could mean when two share it", () => {
    const twins = { ...RAILWAY, tools: ["list-projects", "list.projects"] };
    expect(warningsFor("{ account: railway, tool: list_projects }", [twins])[0]).toContain(
      'Did you mean "list-projects" or "list.projects"?',
    );
  });

  it("escape a server's name, so a bidi control or line separator in it can't reorder or split the line", () => {
    const hostile = { ...RAILWAY, tools: ["deploy\u202e", "list\u2028.*"] };
    expect(warningsFor("{ account: railway, tool: deploy }", [hostile])[0]).toContain(
      'Did you mean "deploy\\u202e"?',
    );
    const [line] = warningsFor('{ account: railway, tool: { matches: "list_.*" } }', [hostile]);
    expect(line).toContain('like "list\\u2028.*"');
    expect(line).not.toMatch(/[\u202e\u2028]/);
  });

  it("say only that part never matches when another listed name is right", () => {
    const [line] = warningsFor("{ account: railway, tool: { one_of: [deploy, list_projects] } }");
    expect(line).toContain(
      'railway has no tool "list_projects", so that part of the rule never matches.',
    );
  });

  it("catch a pattern written from the stubs", () => {
    expect(warningsFor('{ account: railway, tool: { matches: "list_.*" } }')).toEqual([
      `${OWNER_FILE}:2: The tool condition matches no tool railway has, so this rule never matches. Rules match the server's own names, like "list-projects", not the names in heel_stubs.`,
    ]);
  });

  it("follow `provider` and `account: { matches }` to the accounts they reach", () => {
    expect(warningsFor('{ provider: "mcp:railway", tool: list_projects }')).toHaveLength(1);
    expect(warningsFor("{ provider: github, tool: list_projects }")).toEqual([]);
    expect(warningsFor('{ account: { matches: "rail.*" }, tool: list_projects }')).toHaveLength(1);
  });
});

describe("rules heel leaves alone", () => {
  it("a tool the account has", () => {
    expect(warningsFor("{ account: railway, tool: list-projects }")).toEqual([]);
    expect(warningsFor('{ account: railway, tool: { matches: "list-.*" } }')).toEqual([]);
  });

  it("a rule that names no account or provider: it could be for a built-in account", () => {
    expect(warningsFor("{ tool: list_projects }")).toEqual([]);
  });

  it("a rule for an account whose tools heel hasn't listed yet", () => {
    expect(warningsFor("{ account: railway, tool: list_projects }", [])).toEqual([]);
    expect(warningsFor("{ account: other, tool: list_projects }")).toEqual([]);
  });

  it("a rule that could also reach an account heel can't check, where the tool may exist", () => {
    const gh = { alias: "gh", provider: "github", tools: null };
    const notes = { alias: "notes", provider: "mcp:notes", tools: null };
    const either = "{ account: { one_of: [railway, gh] }, tool: list_projects }";
    expect(warningsFor(either, [RAILWAY, gh])).toEqual([]);
    const anyMcp = '{ provider: { matches: "mcp:.*" }, tool: list_projects }';
    expect(warningsFor(anyMcp, [RAILWAY, notes])).toEqual([]);
    expect(warningsFor(anyMcp, [RAILWAY, gh])).toHaveLength(1);
  });

  it("a rule with no tool condition", () => {
    expect(warningsFor("{ account: railway }")).toEqual([]);
  });
});
