import {
  type CallToolResult,
  ProtocolError,
  ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import { BackgroundRunner } from "../../codemode/background.ts";
import type { CallRecord } from "../../codemode/call-record.ts";
import { type ClaimedScript, modulesHash, openParked } from "../../codemode/parking.ts";
import { runScript } from "../../codemode/run.ts";
import { accountModule } from "../../codemode/stubs.ts";
import { approvalStatusForAgent } from "../../store/approvals.ts";
import type { HeelDb } from "../../store/db.ts";
import { findParked, purgeExpiredParked, releaseParked } from "../../store/parked-scripts.ts";
import { errorShape } from "../../util/error-shape.ts";
import { isBuiltInProvider } from "../../vault/providers.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";
import { agentStillLive } from "../agent-tokens.ts";
import { UNLIMITED_SLOT } from "../sandbox-slots.ts";
import { accountsWithTools } from "./listing.ts";
import { takeReason } from "./names.ts";
import { lastExpression, resumeMessage, runCodeResult } from "./results.ts";
import type { McpSurfaceDeps } from "./server.ts";
import type { Held } from "./wait.ts";

const NO_PARKED_SCRIPT =
  "there's no parked script with that resume id: it already ran, expired, your owner stopped it, or it isn't yours";

/** A resumed script's parked state, and the hook that takes its row once it's back at its call. */
function resumeInput(
  db: HeelDb,
  agent: AuthenticatedAgent,
  resume: ClaimedScript | undefined,
  resumeId: string | undefined,
) {
  if (resume === undefined || resumeId === undefined) return {};
  return { resume, onRestored: () => releaseParked(db, agent, resumeId) };
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return undefined;
}

/** What code mode uses of the surface it's served on. */
export interface CodeModeContext {
  deps: McpSurfaceDeps;
  now: () => Date;
  /** The surface's hold, which a parked script waits with; true once decided. */
  hold: (held: Held, decided: () => boolean) => Promise<boolean>;
  /** Whether an approval this agent asked for has been decided (or has expired). */
  approvalDecided: (agent: AuthenticatedAgent, approvalId: string) => boolean;
}

/**
 * Code mode on one MCP surface, served on bare `/mcp`: `run_code`,
 * `heel_stubs`, and the background scripts `run_code` can start.
 */
export function codeMode({ deps, now, hold, approvalDecided }: CodeModeContext) {
  /** Every account the agent may use, as a Python module. */
  async function modulesFor(agent: AuthenticatedAgent) {
    const modules = await Promise.all(
      accountsWithTools(deps, agent).map(async ({ account, tools }) => {
        try {
          // Built-in accounts' reads get `_async` twins; heel marks those, not the server.
          const module = accountModule(account.alias, await tools(AbortSignal.timeout(10_000)), {
            asyncReads: isBuiltInProvider(account.provider),
          });
          if (module === null) return [];
          return [{ ...module, account: account.alias }];
        } catch (error) {
          deps.log.warn(
            { account: account.alias, error: errorShape(error) },
            "account's tools couldn't be listed; it's left out of code mode",
          );
          return [];
        }
      }),
    );
    return modules.flat();
  }

  // Background scripts need code mode and somewhere to park.
  function backgroundRunner(): BackgroundRunner | null {
    if (deps.codeWorker === undefined || deps.parking === undefined) return null;
    return new BackgroundRunner({
      db: deps.db,
      sealer: deps.parking.sealer,
      pipeline: deps.pipeline,
      codeWorker: deps.codeWorker,
      slots: deps.slots,
      modulesFor,
      log: deps.log,
      now,
    });
  }
  const background = backgroundRunner();

  async function heelStubs(
    agent: AuthenticatedAgent,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const wanted = asString(args["account"]);
    const modules = (await modulesFor(agent)).filter(
      (m) => wanted === undefined || m.account === wanted,
    );
    const text = modules
      .map((m) => `# ${m.module}.pyi (account ${m.account})\n${m.stubs}`)
      .join("\n");
    if (text === "") return { content: [{ type: "text", text: "# no accounts" }] };
    return { content: [{ type: "text", text }] };
  }

  async function runCode(
    agent: AuthenticatedAgent,
    args: Record<string, unknown>,
    metaRunId: unknown,
    signal: AbortSignal,
  ): Promise<CallToolResult> {
    const makeWorker = deps.codeWorker;
    if (makeWorker === undefined) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "Code mode isn't available on this host",
      );
    }
    const { args: scriptArgs, reason } = takeReason(args);
    const code = asString(scriptArgs["code"]) ?? "";
    const resumeId = asString(scriptArgs["resume"]);
    const runId = asString(scriptArgs["run_id"]) ?? asString(metaRunId);
    const answer = (error: string): CallToolResult =>
      runCodeResult({ status: "error", stdout: "", calls: [], error });
    if (resumeId !== undefined && code !== "")
      return answer("send either code or resume, not both");
    if (resumeId === undefined && code === "") return answer("send the script as code");
    if (scriptArgs["background"] === true) {
      if (resumeId !== undefined) return answer("a background script can't resume a parked one");
      if (background === null) return answer("background scripts aren't available on this heel");
      const started = background.start(agent, { code, runId, reason });
      if (!started.ok) {
        return runCodeResult({ status: "busy", stdout: "", calls: [], error: started.message });
      }
      return runCodeResult({
        status: "running",
        script: started.id,
        message: `Running in the background. Follow it with heel_status({"script_id": "${started.id}"}); it carries on by itself after any approval.`,
        stdout: "",
        calls: [],
        error: null,
      });
    }
    // A background script that parked is heel's to resume, once its approval is decided.
    if (resumeId !== undefined && background?.isParkedBackground(resumeId) === true) {
      return answer(
        "heel resumes this background script by itself once its approval is decided; follow it with heel_status",
      );
    }
    if (deps.parking !== undefined) purgeExpiredParked(deps.db, now());
    // A parked script still waiting on its approval: say so without taking a slot or loading it.
    if (resumeId !== undefined) {
      if (deps.parking === undefined) return answer(NO_PARKED_SCRIPT);
      const parked = findParked(deps.db, agent, resumeId, now());
      if (parked === null) return answer(NO_PARKED_SCRIPT);
      const status = approvalStatusForAgent(deps.db, agent, parked.approvalId, now());
      if (status === "pending") {
        return runCodeResult({
          status: "pending",
          approvalId: parked.approvalId,
          resume: parked.id,
          message:
            "Still waiting for approval. Check again with heel_status, then resume the same way.",
          stdout: "",
          calls: [],
          error: null,
        });
      }
    }
    const slot = deps.slots?.tryAcquire(agent.agentId) ?? UNLIMITED_SLOT;
    if (!slot.ok)
      return runCodeResult({ status: "busy", stdout: "", calls: [], error: slot.message });
    const worker = makeWorker(agent.agentId);
    // An aborted request (the HTTP request closing) stops its script, so its slot frees now.
    const stop = () => void worker.stop().catch(() => {});
    signal.addEventListener("abort", stop, { once: true });
    // A listener added to a signal that already fired never runs: a client that hung up
    // before this point gets its script stopped now, before it starts.
    if (signal.aborted) stop();
    try {
      const modules = await modulesFor(agent);
      let resume: ClaimedScript | undefined;
      if (resumeId !== undefined && deps.parking !== undefined) {
        // Read, not taken: it's removed only once the script is back at its call (onRestored),
        // so a resume that fails before that leaves it to try again.
        const claimed = openParked(deps.db, deps.parking.sealer, agent, resumeId, now());
        if (claimed === null) {
          return answer("that parked script can't be resumed: it already ran, or expired");
        }
        // The script was checked against these modules when it started; different ones now
        // (an account added, removed or changed) could leave it calling what isn't there.
        if (claimed.modulesHash !== modulesHash(modules)) {
          return answer(
            "your accounts changed since this script parked, so it can't carry on; send the rest as a new script",
          );
        }
        resume = claimed;
      }
      // A resumed script keeps the run id and reason it started with.
      const scriptReason = resume?.reason ?? reason;
      const result = await runScript({
        code,
        agent,
        runId: resume?.runId ?? runId,
        ...(scriptReason !== undefined && { reason: scriptReason }),
        modules,
        pipeline: deps.pipeline,
        worker,
        // A revoked agent, a disabled owner or an expired token stops the script at its next call.
        stillLive: () => agentStillLive(deps.db, agent, now()),
        ...resumeInput(deps.db, agent, resume, resumeId),
        ...(deps.parking !== undefined && {
          parking: { db: deps.db, sealer: deps.parking.sealer, now },
        }),
      });
      return runCodeResult({
        status: result.status,
        ...(result.approvalId !== undefined && { approvalId: result.approvalId }),
        ...(result.resume !== undefined && {
          resume: result.resume,
          message: resumeMessage(result.resume),
        }),
        ...(result.notParked !== undefined && { notParked: result.notParked }),
        stdout: result.stdout,
        ...lastExpression(result.output),
        calls: result.calls,
        error: result.error,
      });
    } finally {
      signal.removeEventListener("abort", stop);
      // runScript stops the worker when the script ends; this covers a throw on the way.
      await worker.stop().catch(() => {});
      slot.release();
    }
  }

  /**
   * `run_code`, held: a script parked at a call that asks waits for
   * the decision and carries on from that call in the same answer.
   */
  async function runCodeHeld(
    agent: AuthenticatedAgent,
    args: Record<string, unknown>,
    runId: unknown,
    held: Held,
  ): Promise<CallToolResult> {
    let result = await runCode(agent, args, runId, held.signal);
    for (;;) {
      const body = (result.structuredContent ?? {}) as Record<string, unknown>;
      const { status, approvalId, resume } = body;
      if (status !== "pending" || typeof approvalId !== "string" || typeof resume !== "string") {
        return result;
      }
      if (!(await hold(held, () => approvalDecided(agent, approvalId)))) return result;
      const next = await runCode(agent, { resume }, runId, held.signal);
      const after = (next.structuredContent ?? {}) as Record<string, unknown>;
      if (after["status"] === "busy") {
        // No slot to carry it on now: the agent keeps its resume id and does it itself.
        return runCodeResult({
          ...(body as Parameters<typeof runCodeResult>[0]),
          message: `The approval is decided, but heel is running as many scripts as it allows. Shortly, call run_code with {"resume": "${resume}"} and no code; don't send the script again.`,
        });
      }
      if (typeof after["stdout"] !== "string" || !Array.isArray(after["calls"])) return next;
      // A resumed script reports only what it did from the parked call on, that call included:
      // put the two together, without the parked call's earlier "ask".
      const before = (body["calls"] as CallRecord[] | undefined) ?? [];
      result = runCodeResult({
        ...(after as Parameters<typeof runCodeResult>[0]),
        stdout: String(body["stdout"] ?? "") + after["stdout"],
        calls: [...before.slice(0, -1), ...after["calls"]],
      });
    }
  }

  return { background, heelStubs, runCodeHeld };
}
