import { describe, expect, it } from "vitest";
import { MontyWorker } from "../../src/codemode/monty.ts";
import { runScript } from "../../src/codemode/run.ts";
import { accountModule } from "../../src/codemode/stubs.ts";
import { oneRule, pipelineHarness } from "../helpers/pipeline.ts";

/**
 * Code mode's run loop (D6a) with real Monty in-process driving the real
 * pipeline (fake provider). D6b moves Monty into a sandboxed worker.
 */

const TOOLS = [
  {
    name: "send",
    description: "Send mail.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string" },
        recipients: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "trash",
    inputSchema: {
      type: "object",
      properties: { action: { type: "string" }, items: { type: "integer" } },
      required: ["action"],
    },
  },
];

function setUp(owner: string) {
  const h = pipelineHarness({ owner });
  const module = accountModule("gmail-work", TOOLS);
  if (module === null) throw new Error("no module");
  const run = (code: string, runId?: string, limits = {}) =>
    runScript({
      code,
      agent: h.agent,
      runId,
      modules: [{ ...module, account: "gmail-work" }],
      pipeline: h.pipeline,
      worker: new MontyWorker(),
      limits,
    });
  return { h, run };
}

const SEND = `gmail_work.send(action="email.send", recipients=["bob@vendor.com"], subject="Q3")`;

describe("running a script", () => {
  it("resumes an allowed call with its result", async () => {
    const { run } = setUp(oneRule("{ action: email.send }"));
    const result = await run(`import gmail_work\nr = ${SEND}\nprint(r)`);
    expect(result).toMatchObject({
      status: "completed",
      calls: [{ tool: "send", decision: "allow" }],
    });
    expect(result.stdout).toContain("send");
  });

  it("names the rule that allowed or denied a call, and says when no rule matched (#392)", async () => {
    const { run } = setUp(`rules:
  - name: mail
    match: { action: email.send }
    then: allow
  - name: no-trash
    match: { action: email.remove }
    then: deny
`);
    const result = await run(
      [
        "import gmail_work",
        SEND,
        'for a in ["email.remove", "email.archive"]:',
        "    try:",
        "        gmail_work.trash(action=a)",
        "    except PermissionError:",
        "        pass",
      ].join("\n"),
    );
    expect(result.calls).toEqual([
      { account: "gmail-work", tool: "send", decision: "allow", rule: "mail" },
      { account: "gmail-work", tool: "trash", decision: "deny", rule: "no-trash" },
      { account: "gmail-work", tool: "trash", decision: "deny" },
    ]);
  });

  it("raises a denial at the call, as a PermissionError the script may catch", async () => {
    const { run } = setUp(oneRule("{ action: email.send }", "deny"));
    const result = await run(
      `import gmail_work\ntry:\n    ${SEND}\nexcept PermissionError as e:\n    print("denied:", e)\nprint("went on")`,
    );
    expect(result).toMatchObject({ status: "completed", calls: [{ decision: "deny" }] });
    expect(result.stdout).toContain("denied: heel denied send on gmail-work");
    expect(result.stdout).toContain("went on");
  });

  it("I-59: an ask stops the script for good; try/except can't swallow it", async () => {
    const { h, run } = setUp(oneRule("{ action: email.send }", "ask"));
    const result = await run(
      `import gmail_work\ntry:\n    ${SEND}\nexcept BaseException:\n    print("caught")\nprint("after")\n${SEND.replace("Q3", "Q4")}`,
    );
    expect(result).toMatchObject({ status: "pending", approvalId: expect.any(String) });
    expect(result.stdout).not.toContain("caught");
    expect(result.stdout).not.toContain("after");
    expect(h.provider.executed).toEqual([]);
  });

  it("carries the script's heel_reason, and the code surface's MCP client, onto the approval", async () => {
    const { h } = setUp(oneRule("{ action: email.send }", "ask"));
    const module = accountModule("gmail-work", TOOLS);
    if (module === null) throw new Error("no module");
    const result = await runScript({
      code: `import gmail_work\n${SEND}`,
      agent: { ...h.agent, clientName: "claude-code" },
      reason: "Sending Bob the Q3 numbers he asked for.",
      modules: [{ ...module, account: "gmail-work" }],
      pipeline: h.pipeline,
      worker: new MontyWorker(),
    });
    expect(result.status).toBe("pending");
    expect(h.approvals.rows.at(-1)?.request).toMatchObject({
      reason: "Sending Bob the Q3 numbers he asked for.",
      client: "claude-code",
    });
  });

  it("I-62: a pause stops the script at its next call", async () => {
    const { h, run } = setUp(oneRule("{ action: email.send }"));
    h.pauses.paused.global = true;
    const result = await run(`import gmail_work\n${SEND}\nprint("after")`);
    expect(result).toMatchObject({ status: "paused", calls: [{ decision: "paused" }] });
    expect(result.stdout).not.toContain("after");
  });

  it("I-27: each call is checked and counted on its own, so a loop meets the same limits", async () => {
    const { h, run } = setUp(`rules:
  - match: { action: email.remove, items: { over: 2, per: run } }
    then: deny
  - match: { action: email.remove }
    then: allow
`);
    const result = await run(
      `import gmail_work\nfor i in range(3):\n    try:\n        gmail_work.trash(action="email.remove")\n    except PermissionError:\n        print("stopped at", i)`,
      "run-1",
    );
    expect(result.calls.map((c) => c.decision)).toEqual(["allow", "allow", "deny"]);
    expect(result.stdout).toContain("stopped at 2");
    expect(h.provider.executed).toHaveLength(2);
  });

  it("type-checks against the stubs before any call runs", async () => {
    const { h, run } = setUp(oneRule("{ action: email.send }"));
    const result = await run(`import gmail_work\ngmail_work.send(action=3)`);
    expect(result).toMatchObject({ status: "error", calls: [] });
    expect(h.provider.executed).toEqual([]);
  });

  it("stops a script past its call limit", async () => {
    const { run } = setUp(oneRule("{ action: email.send }"));
    const result = await run(`import gmail_work\nfor i in range(5):\n    ${SEND}`, undefined, {
      maxCalls: 2,
    });
    expect(result.status).toBe("error");
    expect(result.calls).toHaveLength(2);
  });

  it("refuses the environment and files", async () => {
    const { run } = setUp(oneRule("{ action: email.send }"));
    const env = await run(`import os\nos.getenv("HOME")`);
    expect(env.status).toBe("error");
  });
});
