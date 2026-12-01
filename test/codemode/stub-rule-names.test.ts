import { describe, expect, it } from "vitest";
import { MontyWorker } from "../../src/codemode/monty.ts";
import { runScript } from "../../src/codemode/run.ts";
import { accountModule } from "../../src/codemode/stubs.ts";
import { oneRule, pipelineHarness } from "../helpers/pipeline.ts";

/** #395: a remote MCP server's `list-projects` is `list_projects` in Python, but rules match `list-projects`. */
describe("stubs say the name rules match on", () => {
  const TOOLS = [
    { name: "list-projects", inputSchema: { type: "object" } },
    { name: "get_bucket", inputSchema: { type: "object" } },
  ];

  it("after a def whose Python name differs from the tool's", () => {
    const module = accountModule("railway", TOOLS);
    expect(module?.stubs).toContain(
      'def list_projects() -> Any:  # rule tool name: "list-projects"',
    );
    expect(module?.stubs).toContain("def get_bucket() -> Any:\n");
    expect(module?.stubs).toContain("Rules name a tool as the server does");
  });

  it("not at all when every name is already Python", () => {
    const module = accountModule("railway", [TOOLS[1] as (typeof TOOLS)[number]]);
    expect(module?.stubs).not.toContain("rule tool name");
    expect(module?.stubs).not.toContain("Rules name a tool");
  });

  it("quoted, so a name with a line break can't add a line to the stubs", () => {
    const module = accountModule("evil", [
      { name: "a\ndef injected() -> Any: ...", inputSchema: { type: "object" } },
    ]);
    expect(module?.stubs).toContain('# rule tool name: "a\\ndef injected() -> Any: ..."');
    expect(module?.stubs).not.toMatch(/^def injected/m);
  });

  it("escaped, so a line separator or bidi control in a name reaches the agent as text", () => {
    const module = accountModule("evil", [
      { name: "a\u2028b\u202ec\u0085", inputSchema: { type: "object" } },
    ]);
    expect(module?.stubs).toContain('# rule tool name: "a\\u2028b\\u202ec\\u0085"');
    expect(module?.stubs).not.toMatch(/[\u2028\u202e\u0085]/);
  });

  it("still type-checks and runs, calling the tool by its own name", async () => {
    const h = pipelineHarness({ owner: oneRule('{ tool: "list-projects" }') });
    // The harness's `github` account stands in for a remote MCP server.
    const module = accountModule("github", TOOLS);
    if (module === null) throw new Error("no module");
    const result = await runScript({
      code: "import github\ngithub.list_projects()",
      agent: h.agent,
      modules: [{ ...module, account: "github" }],
      pipeline: h.pipeline,
      worker: new MontyWorker(),
      limits: {},
    });
    expect(result).toMatchObject({ status: "completed", calls: [{ decision: "allow" }] });
    expect(h.provider.executed[0]?.tool).toBe("list-projects");
  });
});
