import { type AuthenticatedAgent, agentStillLive } from "../gateway/agent-tokens.ts";
import { type SandboxSlots, UNLIMITED_SLOT } from "../gateway/sandbox-slots.ts";
import type { Logger } from "../log.ts";
import { agentOfToken } from "../store/agent-tokens.ts";
import { approvalStatusById } from "../store/approvals.ts";
import {
  type ActiveScript,
  activeScriptOf,
  type BackgroundScriptStatus,
  deleteExpiredScripts,
  endRunningScripts,
  insertBackgroundScript,
  isBackgroundParked,
  listActiveScripts,
  markScriptResumed,
  orgScript,
  parkedScriptApprovals,
  scriptParkedOn,
} from "../store/background-scripts.ts";
import { newId } from "../store/ids.ts";
import { stopParked } from "../store/parked-scripts.ts";
import {
  BACKGROUND_WALL_MS,
  type RunningScript,
  runSegment,
  type SegmentDeps,
  type SegmentRunner,
} from "./background-segment.ts";
import {
  BACKGROUND_RESULT_MS,
  type BackgroundView,
  finishScript,
  readView,
} from "./background-store.ts";

/**
 * Background code-mode scripts:
 *
 * - `run_code({ background: true })` starts a script and answers at once
 *   with its id; heel runs it with no request held open, up to 10 minutes
 *   of compute (time waiting in heel doesn't count) and 30 minutes in all,
 *   per segment (from a start or a resume to the next park or the end).
 * - An agent has one running or parked at a time (a unique index).
 * - A call that asks parks it. When the owner approves, heel resumes it
 *   by itself: the parked call goes through the pipeline again, so the
 *   approval, rules and pauses still decide it. A denial ends the script, so
 *   no code runs because someone pressed Deny.
 * - Before each call heel checks the token that started it, its agent and
 *   owner are still good; a revoked agent's script stops at its next call.
 * - What it printed and returned is sealed with the vault's key, kept a day,
 *   and readable only by its agent (`heel_status({ script_id })`).
 * - The owner sees running and parked scripts on the Agents page and in
 *   `heel status`, and can stop them.
 */

/** How soon an approved script that found no free sandbox is tried again. */
const RESUME_RETRY_MS = 5_000;

export interface BackgroundDeps extends SegmentDeps {
  slots?: SandboxSlots | undefined;
  log: Logger;
}

export type StartOutcome = { ok: true; id: string } | { ok: false; message: string };

export class BackgroundRunner {
  readonly #deps: BackgroundDeps;
  /** Scripts running in this process, by id, with what stops them. */
  readonly #running = new Map<string, RunningScript>();
  /** Approvals whose resume is waiting for a free sandbox, retried on a timer. */
  readonly #retrying = new Set<string>();
  #closed = false;
  /** What each segment this runner starts reports back to. */
  readonly #segments: SegmentRunner;

  constructor(deps: BackgroundDeps) {
    this.#deps = deps;
    this.#segments = {
      deps,
      running: this.#running,
      approvalDecided: (approvalId) => this.approvalDecided(approvalId),
    };
  }

  /**
   * At start: scripts left running by an earlier process can't be restored,
   * so they're ended; parked ones whose approval was decided meanwhile are
   * resumed or ended, as if the decision had just been made.
   */
  recover(): void {
    const now = this.#deps.now();
    endRunningScripts(this.#deps.db, now, new Date(now.getTime() + BACKGROUND_RESULT_MS));
    deleteExpiredScripts(this.#deps.db, now);
    this.#sweep();
  }

  /**
   * Acts on parked scripts whose approval was decided, or ran out, without the
   * decision reaching the runner: approvals expire lazily, and a resume may have
   * found no free sandbox. Called whenever scripts are started, read or listed.
   */
  #sweep(): void {
    const parked = parkedScriptApprovals(this.#deps.db);
    for (const { approvalId } of parked) if (approvalId !== null) this.approvalDecided(approvalId);
  }

  /** Starts a script in the background, or says why not (the agent has one going, no slot). */
  start(
    agent: AuthenticatedAgent,
    script: { code: string; runId?: string | undefined; reason?: string | undefined },
  ): StartOutcome {
    if (this.#closed) return { ok: false, message: "heel is shutting down" };
    this.#sweep();
    const active = activeScriptOf(this.#deps.db, agent.agentId);
    if (active !== null) {
      return {
        ok: false,
        message: `you already have a background script ${activityOf(active.status)} (${active.id}); follow it with heel_status, or wait for it to end`,
      };
    }
    const slot = this.#deps.slots?.tryAcquire(agent.agentId) ?? UNLIMITED_SLOT;
    if (!slot.ok) return { ok: false, message: slot.message };
    const id = newId("script");
    const now = this.#deps.now();
    try {
      insertBackgroundScript(
        this.#deps.db,
        {
          id,
          orgId: agent.orgId,
          agentId: agent.agentId,
          ownerId: agent.ownerId,
          tokenId: agent.tokenId,
        },
        now,
        new Date(now.getTime() + BACKGROUND_WALL_MS + BACKGROUND_RESULT_MS),
      );
    } catch {
      // Another start won the unique index between the check and here.
      slot.release();
      return {
        ok: false,
        message: "you already have a background script going; follow it with heel_status",
      };
    }
    void runSegment(this.#segments, id, agent, slot.release, {
      code: script.code,
      runId: script.runId,
      reason: script.reason,
    });
    return { ok: true, id };
  }

  /**
   * Called once an approval's decision has committed. A background script
   * parked on it resumes (approved) or ends (denied, expired).
   */
  approvalDecided(approvalId: string): void {
    if (this.#closed) return;
    const row = scriptParkedOn(this.#deps.db, approvalId);
    if (row === undefined || row.parkedId === null) return;
    const approval = approvalStatusById(this.#deps.db, approvalId);
    if (approval === undefined) return;
    const status = statusNow(approval, () => this.#deps.now());
    if (status === "pending") return;
    if (status !== "approved") {
      stopParked(this.#deps.db, row.orgId, approvalId);
      finishScript(this.#deps, row.id, row.agentId, "stopped", {
        stdout: "",
        calls: [],
        error: endedBecause(status),
      });
      return;
    }
    const agent = agentOfToken(this.#deps.db, row.tokenId);
    if (agent === null || !agentStillLive(this.#deps.db, agent, this.#deps.now())) {
      stopParked(this.#deps.db, row.orgId, approvalId);
      finishScript(this.#deps, row.id, row.agentId, "stopped", {
        stdout: "",
        calls: [],
        error: "the agent's access was revoked or expired before the script could carry on",
      });
      return;
    }
    const slot = this.#deps.slots?.tryAcquire(agent.agentId) ?? UNLIMITED_SLOT;
    if (!slot.ok) {
      // No room right now: it stays parked and is tried again shortly, and on every sweep.
      this.#deps.log.warn(
        { script: row.id },
        "background script approved, but no sandbox is free to resume it",
      );
      if (!this.#retrying.has(approvalId)) {
        this.#retrying.add(approvalId);
        const retry = setTimeout(() => {
          this.#retrying.delete(approvalId);
          this.approvalDecided(approvalId);
        }, RESUME_RETRY_MS);
        retry.unref?.();
      }
      return;
    }
    const parkedId = row.parkedId;
    markScriptResumed(this.#deps.db, row.id, this.#deps.now());
    void runSegment(this.#segments, row.id, agent, slot.release, { parkedId });
  }

  /** Whether a background script is parked on this approval. */
  waitsOn(approvalId: string): boolean {
    return scriptParkedOn(this.#deps.db, approvalId) !== undefined;
  }

  /** Whether a parked script id belongs to a background script (heel resumes those, not the agent). */
  isParkedBackground(parkedId: string): boolean {
    return isBackgroundParked(this.#deps.db, parkedId);
  }

  /** Ends the background script parked on this approval (the approval page's Stop the script). */
  stopWaitingOn(approvalId: string): void {
    const row = scriptParkedOn(this.#deps.db, approvalId);
    if (row !== undefined) this.stop(row.id, row.orgId);
  }

  /** Stops a script, running or parked (the owner's Stop, a revoke). False when it wasn't going. */
  stop(id: string, orgId: string, reason = "stopped by its owner"): boolean {
    const row = orgScript(this.#deps.db, orgId, id);
    if (row === undefined) return false;
    const running = this.#running.get(id);
    if (running !== undefined) {
      running.stopped = reason;
      void running.worker.stop();
      return true;
    }
    if (row.status === "parked") {
      if (row.approvalId !== null) stopParked(this.#deps.db, row.orgId, row.approvalId);
      finishScript(this.#deps, row.id, row.agentId, "stopped", {
        stdout: "",
        calls: [],
        error: reason,
      });
      return true;
    }
    return false;
  }

  /** Stops every script of an agent (it was revoked or its token rotated). */
  stopAgent(orgId: string, agentId: string): void {
    for (const s of this.list([agentId], "agent")) {
      this.stop(s.id, orgId, "its agent was revoked, or its token replaced");
    }
  }

  /** What the agent that started a script may read about it; null for anyone else's. */
  view(agent: AuthenticatedAgent, id: string): BackgroundView | null {
    this.#sweep();
    return readView(this.#deps, agent, id);
  }

  /** Running and parked scripts of these agents or owners, for the Agents page and heel status. */
  list(ids: readonly string[] | null, by: "owner" | "agent" = "owner"): ActiveScript[] {
    if (by === "owner") this.#sweep();
    return listActiveScripts(this.#deps.db, ids, by);
  }

  /** Stops every running script; called when heel shuts down. */
  async close(): Promise<void> {
    this.#closed = true;
    const running = [...this.#running.values()];
    for (const r of running) r.stopped = "heel shut down";
    await Promise.all(running.map((r) => r.worker.stop().catch(() => {})));
  }
}

function activityOf(status: BackgroundScriptStatus): string {
  if (status === "parked") return "waiting for approval";
  return "running";
}

type ApprovalState = NonNullable<ReturnType<typeof approvalStatusById>>;

/** Approvals expire lazily: a pending one past its time is expired. */
function statusNow(approval: ApprovalState, now: () => Date): ApprovalState["status"] | "expired" {
  if (approval.status === "pending" && approval.expiresAt.getTime() <= now().getTime()) {
    return "expired";
  }
  return approval.status;
}

function endedBecause(status: ApprovalState["status"] | "expired"): string {
  if (status === "denied") return "the owner denied the call the script was waiting on";
  return "the approval the script was waiting on expired";
}
