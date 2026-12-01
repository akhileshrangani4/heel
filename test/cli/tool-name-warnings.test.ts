import { describe, expect, it } from "vitest";
import { renderStatus, type StatusInput } from "../../src/cli/commands/status.ts";
import { formatCheckReport } from "../../src/cli/rules-report.ts";
import { paint } from "../../src/cli/style.ts";
import { compileRules, OWNER_FILE, oneRule } from "../helpers/pipeline.ts";

/** #395: `heel rules check` and `heel status` say when a rule names a tool its MCP account doesn't have. */

const RAILWAY = { alias: "railway", provider: "mcp:railway", tools: ["list-projects"] };
const DEAD = `${OWNER_FILE}:2: railway has no tool "list_projects", so this rule never matches. Did you mean "list-projects"?`;

describe("heel rules check", () => {
  it("warns about the rule, with the name the server uses", () => {
    const set = compileRules({ owner: oneRule("{ account: railway, tool: list_projects }") });
    const report = formatCheckReport({ set, files: [], warnings: [] }, [], paint(false), [RAILWAY]);
    expect(report).toContain(DEAD);
  });

  it("says nothing without tool names from heel", () => {
    const set = compileRules({ owner: oneRule("{ account: railway, tool: list_projects }") });
    expect(formatCheckReport({ set, files: [], warnings: [] }, null)).not.toContain("has no tool");
  });
});

describe("heel status", () => {
  const input = (toolWarnings: readonly string[]): StatusInput => ({
    url: "http://localhost:7301",
    ping: { version: "0", passkeys: 1, notifiedDevices: 1 },
    approvals: [],
    agents: [],
    accounts: [],
    pauses: [],
    proposals: [],
    scripts: [],
    toolWarnings,
  });

  it("lists rules that never match under Needs you", () => {
    const screen = renderStatus(input([DEAD]), paint(false));
    expect(screen).toContain("Needs you");
    expect(screen).toContain('railway has no tool "list_projects"');
  });

  it("shows three and points at heel rules check for the rest", () => {
    const screen = renderStatus(input([DEAD, DEAD, DEAD, DEAD]), paint(false));
    expect(screen.split(`${OWNER_FILE}:2:`)).toHaveLength(4);
    expect(screen).toContain("And 1 more: heel rules check");
  });
});
