import { isAbsolute } from "node:path";
import type { Context } from "hono";
import { z } from "zod";
import type { CliResult } from "../definitions/cli/definition.ts";
import { runsOutsideSandbox } from "../definitions/sandbox-choice.ts";
import { accountsUsableBy } from "../store/account-access.ts";
import type { HeelDb } from "../store/db.ts";
import { cliProvider, isCliProvider } from "../vault/providers.ts";
import type { AuthenticatedAgent } from "./agent-tokens.ts";
import { cleanReason } from "./mcp/names.ts";
import type { Pipeline } from "./pipeline/pipeline.ts";
import type { PipelineResult } from "./pipeline/result.ts";
import { type SandboxSlots, UNLIMITED_SLOT } from "./sandbox-slots.ts";

/**
 * The CLI runner's endpoint: `heel run` posts the
 * command line, the directory it runs in, and optionally the account. Without
 * an account, heel picks the agent owner's one CLI account for that command,
 * and refuses when there are none or several.
 *
 * Answers are JSON with the same statuses as the HTTP proxy: 200 with the
 * program's exit code and output for an allow, 202 for an ask, 403 for a
 * deny, 423 for a pause, 410 for an expired approval. 429 with `busy` means
 * the agent, or heel as a whole, already has as many commands and scripts
 * running as it allows (gateway/sandbox-slots.ts); nothing ran.
 */

export const RunRequestSchema = z.strictObject({
  argv: z.array(z.string().max(65_536)).min(1).max(4_096),
  cwd: z.string().max(4_096),
  runId: z.string().max(256).optional(),
  account: z.string().max(128).optional(),
  /** `heel run --reason`: why the agent runs it, shown to the approver, never part of the call. */
  reason: z.string().max(4_096).optional(),
});

export interface RunRouteDeps {
  db: HeelDb;
  pipeline: Pipeline;
  /**
   * False when bubblewrap isn't usable here: every command is refused as a
   * heel error (exit 70), except on an account its owner connected with
   * `--no-sandbox`.
   */
  sandbox: boolean;
  /** How many commands may run at once, shared with code mode; unlimited when absent. */
  slots?: SandboxSlots | undefined;
}

/** A command line and its directory fit well under this; anything larger is refused unread. */
export const MAX_RUN_BODY_BYTES = 1024 * 1024;

const deny = (c: Context, reason: string, status: 400 | 404 | 409 = 400) =>
  c.json({ status: "denied", reason, rule: null }, status);

function respond(c: Context, result: PipelineResult): Response {
  switch (result.status) {
    case "allowed": {
      const ran = result.result as CliResult;
      // A limit or an abort stopped the program: the spec's exit 70, with what it printed.
      if (ran.stopped !== undefined) return c.json({ status: "error", ...ran }, 200);
      return c.json({ status: "ran", ...ran }, 200);
    }
    case "pending":
      return c.json(
        {
          status: "pending",
          approvalId: result.approvalId,
          check: `/approvals/${result.approvalId}`,
        },
        202,
      );
    case "denied":
      return c.json(
        {
          status: "denied",
          reason: result.reason,
          rule: result.rule,
          ...(result.detail !== undefined && { message: result.detail }),
        },
        403,
      );
    case "paused":
      return c.json({ status: "paused", scope: result.scope }, 423);
    case "expired":
      return c.json({ status: "expired", approvalId: result.approvalId }, 410);
    case "upstream_error":
      return c.json(
        {
          status: "error",
          upstreamStatus: result.upstreamStatus,
          ...(result.message !== undefined && { message: result.message }),
        },
        502,
      );
    case "upstream_outcome_unknown":
      return c.json({ status: "outcome_unknown" }, 502);
  }
}

export async function handleRun(
  c: Context,
  agent: AuthenticatedAgent,
  deps: RunRouteDeps,
): Promise<Response> {
  if (Number(c.req.header("content-length") ?? "0") > MAX_RUN_BODY_BYTES) {
    return deny(c, "invalid_request");
  }
  let body: unknown;
  try {
    const text = await c.req.text();
    if (Buffer.byteLength(text) > MAX_RUN_BODY_BYTES) return deny(c, "invalid_request");
    body = JSON.parse(text);
  } catch {
    return deny(c, "invalid_request");
  }
  const parsed = RunRequestSchema.safeParse(body);
  if (!parsed.success) return deny(c, "invalid_request");
  const { argv, cwd, runId } = parsed.data;
  const reason = cleanReason(parsed.data.reason);
  // Absolute only; the definition resolves it, symlinks and all, before any check.
  if (!isAbsolute(cwd)) return deny(c, "invalid_request");
  const command = argv[0] as string;
  const named = parsed.data.account;
  const candidates = accountsUsableBy(deps.db, agent.orgId, agent.ownerId).filter((account) => {
    if (!isCliProvider(account.provider)) return false;
    if (named === undefined) return account.provider === cliProvider(command);
    return account.alias === named;
  });
  // Without the sandbox, only an account its owner chose to run outside it can run (ADR 0011).
  if (!deps.sandbox && !candidates.some((account) => runsOutsideSandbox(account.settings))) {
    return c.json({ status: "error", reason: "sandbox_unavailable" }, 503);
  }
  if (candidates.length === 0) return deny(c, "unknown_endpoint", 404);
  if (candidates.length > 1) return deny(c, "account_ambiguous", 409);
  const account = candidates[0] as (typeof candidates)[number];
  const slot = deps.slots?.tryAcquire(agent.agentId) ?? UNLIMITED_SLOT;
  if (!slot.ok) {
    return c.json(
      {
        status: "busy",
        limit: slot.code,
        message: slot.message,
      },
      429,
    );
  }
  try {
    const result = await deps.pipeline.run({
      agent,
      surface: "cli",
      account: account.alias,
      tool: command,
      args: { argv, cwd },
      ...(runId !== undefined && { runId }),
      ...(reason !== undefined && { reason }),
      // A client that hangs up stops its command, and frees the slot now (as run_code does).
      signal: c.req.raw.signal,
    });
    return respond(c, result);
  } finally {
    slot.release();
  }
}
