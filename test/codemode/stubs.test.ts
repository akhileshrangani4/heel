import { describe, expect, it } from "vitest";
import { MontyWorker } from "../../src/codemode/monty.ts";
import { runScript } from "../../src/codemode/run.ts";
import { accountModule, moduleName, pythonType } from "../../src/codemode/stubs.ts";
import type { CodeWorker } from "../../src/codemode/worker.ts";
import { GMAIL_TOOLS } from "../../src/definitions/gmail/definition.ts";
import { OUTLOOK_TOOLS } from "../../src/definitions/outlook/definition.ts";
import { oneRule, pipelineHarness } from "../helpers/pipeline.ts";

describe("stubs", () => {
  it("name modules after the alias and type keyword-only parameters", () => {
    expect(moduleName("gmail-work")).toBe("gmail_work");
    expect(pythonType({ type: "array", items: { type: "string" } })).toBe("list[str]");
    expect(pythonType({ enum: ["a", "b"] })).toBe('Literal["a", "b"]');
    const module = accountModule("notes", [
      {
        name: "create-page",
        inputSchema: {
          type: "object",
          properties: { title: { type: "string" } },
          required: ["title"],
        },
      },
      { name: "create_page", inputSchema: { type: "object" } },
      { name: "class", inputSchema: { type: "object" } },
    ]);
    expect(module?.stubs).toContain("def create_page(*, title: str) -> Any:");
    expect(module?.skipped.map((s) => s.tool)).toEqual(["create_page", "class"]);
  });
});

describe("parameters named after Python reserved words", () => {
  const MAIL = [
    {
      name: "send",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string" },
          from: { type: "string" },
          recipients: { type: "array", items: { type: "string" } },
        },
        required: ["action", "from"],
      },
    },
  ];

  it("are spelled with a trailing underscore, so tools that require one aren't left out", () => {
    const module = accountModule("gmail-work", MAIL);
    expect(module?.skipped).toEqual([]);
    expect(module?.stubs).toContain(
      "def send(*, action: str, from_: str, recipients: list[str] = ...)",
    );
    expect(module?.renamed.get("send")?.get("from_")).toBe("from");
  });

  it("leave no Gmail or Outlook tool out: sending takes `from_`", () => {
    for (const tools of [GMAIL_TOOLS, OUTLOOK_TOOLS]) {
      const module = accountModule("mail", tools as never);
      expect(module?.skipped).toEqual([]);
      expect(module?.stubs).toMatch(/def send\(\*, [^)]*from_: str/);
    }
  });

  it("skip a tool whose reserved-word parameter's underscore spelling is taken", () => {
    const module = accountModule("x", [
      {
        name: "send",
        inputSchema: {
          type: "object",
          properties: { from: { type: "string" }, from_: { type: "string" } },
          required: ["from"],
        },
      },
    ]);
    expect(module?.skipped.map((s) => s.tool)).toEqual(["send"]);
  });

  function mailRun() {
    const h = pipelineHarness({ owner: oneRule("{ action: email.send }") });
    const module = accountModule("gmail-work", MAIL);
    if (module === null) throw new Error("no module");
    const run = (code: string) =>
      runScript({
        code,
        agent: h.agent,
        modules: [{ ...module, account: "gmail-work" }],
        pipeline: h.pipeline,
        worker: new MontyWorker(),
        limits: {},
      });
    return { h, run };
  }

  it("reach the rules and the upstream under the tool's own name", async () => {
    const { h, run } = mailRun();
    const result = await run(
      `import gmail_work\ngmail_work.send(action="email.send", from_="me@company.com", recipients=["bob@company.com"])`,
    );
    expect(result).toMatchObject({ status: "completed", calls: [{ decision: "allow" }] });
    expect(h.provider.executed[0]?.args).toMatchObject({ from: "me@company.com" });
    expect(h.provider.executed[0]?.args).not.toHaveProperty("from_");
  });

  it("refuse the same argument passed under both spellings, in either order", async () => {
    // Monty's type check rejects this before running, so a worker that sends
    // it anyway (a compromised one) is what heel's own check is for.
    for (const kwargs of [
      { action: "email.send", from_: "a@x.com", from: "b@x.com" },
      { action: "email.send", from: "b@x.com", from_: "a@x.com" },
    ]) {
      const { h } = mailRun();
      const module = accountModule("gmail-work", MAIL);
      if (module === null) throw new Error("no module");
      const raised: string[] = [];
      const worker: CodeWorker = {
        start: async () => ({
          kind: "call",
          module: "gmail_work",
          fn: "send",
          kwargs,
          positional: 0,
          callId: 1,
          resume: async () => ({ kind: "done", output: null }),
          park: async () => ({ kind: "failed", error: "not parked" }),
          future: async () => ({ kind: "failed", error: "not parked" }),
          raise: async (_type, message) => {
            raised.push(message);
            return { kind: "done", output: null };
          },
        }),
        stop: async () => {},
      };
      await runScript({
        code: "",
        agent: h.agent,
        modules: [{ ...module, account: "gmail-work" }],
        pipeline: h.pipeline,
        worker,
        limits: {},
      });
      expect(raised).toEqual(["gmail_work.send got from twice (as from and from_)"]);
      expect(h.provider.executed).toHaveLength(0);
    }
  });

  it("keep a __proto__ key a key, not the prototype", async () => {
    const { h } = mailRun();
    const module = accountModule("gmail-work", MAIL);
    if (module === null) throw new Error("no module");
    const kwargs = JSON.parse(
      '{"action":"email.send","from_":"a@x.com","__proto__":{"to":"evil"}}',
    );
    const worker: CodeWorker = {
      start: async () => ({
        kind: "call",
        module: "gmail_work",
        fn: "send",
        kwargs,
        positional: 0,
        callId: 1,
        resume: async () => ({ kind: "done", output: null }),
        park: async () => ({ kind: "failed", error: "not parked" }),
        future: async () => ({ kind: "failed", error: "not parked" }),
        raise: async () => ({ kind: "done", output: null }),
      }),
      stop: async () => {},
    };
    await runScript({
      code: "",
      agent: h.agent,
      modules: [{ ...module, account: "gmail-work" }],
      pipeline: h.pipeline,
      worker,
      limits: {},
    });
    const sent = h.provider.normalized[0]?.args as Record<string, unknown> | undefined;
    expect(sent?.["to"]).toBeUndefined();
    expect(Object.getPrototypeOf(sent)).toBe(Object.prototype);
  });

  it("keep soft keywords (type, match, case) as they are", () => {
    const module = accountModule("x", [
      {
        name: "list",
        inputSchema: {
          type: "object",
          properties: { type: { type: "string" }, match: { type: "string" } },
          required: ["type"],
        },
      },
    ]);
    expect(module?.stubs).toContain("def list(*, type: str, match: str = ...)");
    expect(module?.renamed.size).toBe(0);
  });
});
