import { and, eq, lte } from "drizzle-orm";
import { type AuthenticatedAgent, agentStillLive } from "../gateway/agent-tokens.ts";
import { type SandboxSlots, UNLIMITED_SLOT } from "../gateway/sandbox-slots.ts";
import type { Logger } from "../log.ts";
import { newId } from "../store/ids.ts";
import { approvals } from "../store/schema/approvals.ts";
import { backgroundScripts } from "../store/schema/scripts.ts";
import {
  BACKGROUND_WALL_MS,
  type RunningScript,
  runSegment,
  type SegmentDeps,
  type SegmentRunner,
} from "./background-segment.ts";
import {
  type ActiveScript,
  activeScriptOf,
  agentOfToken,
  BACKGROUND_RESULT_MS,
  type BackgroundView,
  finishScript,
  listActive,
  readView,
} from "./background-store.ts";
import { stopParked } from "./parking.ts";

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
    this.#deps.db
      .update(backgroundScripts)
      .set({
        status: "ended",
        updatedAt: now,
        expiresAt: new Date(now.getTime() + BACKGROUND_RESULT_MS),
      })
      .where(eq(backgroundScripts.status, "running"))
      .run();
    this.#deps.db.delete(backgroundScripts).where(lte(backgroundScripts.expiresAt, now)).run();
    this.#sweep();
  }

  /**
   * Acts on parked scripts whose approval was decided, or ran out, without the
   * decision reaching the runner: approvals expire lazily, and a resume may have
   * found no free sandbox. Called whenever scripts are started, read or listed.
   */
  #sweep(): void {
    const parked = this.#deps.db
      .select({ approvalId: backgroundScripts.approvalId })
      .from(backgroundScripts)
      .where(eq(backgroundScripts.status, "parked"))
      .all();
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
        message: `you already have a background script ${active.status === "parked" ? "waiting for approval" : "running"} (${active.id}); follow it with heel_status, or wait for it to end`,
      };
    }
    const slot = this.#deps.slots?.tryAcquire(agent.agentId) ?? UNLIMITED_SLOT;
    if (!slot.ok) return { ok: false, message: slot.message };
    const id = newId("script");
    const now = this.#deps.now();
    try {
      this.#deps.db
        .insert(backgroundScripts)
        .values({
          id,
          orgId: agent.orgId,
          agentId: agent.agentId,
          ownerId: agent.ownerId,
          tokenId: agent.tokenId,
          status: "running",
          startedAt: now,
          updatedAt: now,
          expiresAt: new Date(now.getTime() + BACKGROUND_WALL_MS + BACKGROUND_RESULT_MS),
        })
        .run();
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
    const row = this.#deps.db
      .select()
      .from(backgroundScripts)
      .where(
        and(eq(backgroundScripts.approvalId, approvalId), eq(backgroundScripts.status, "parked")),
      )
      .get();
    if (row === undefined || row.parkedId === null) return;
    const approval = this.#deps.db
      .select({ status: approvals.status, expiresAt: approvals.expiresAt })
      .from(approvals)
      .where(eq(approvals.id, approvalId))
      .get();
    if (approval === undefined) return;
    // Approvals expire lazily: a pending one past its time is expired.
    const status =
      approval.status === "pending" && approval.expiresAt.getTime() <= this.#deps.now().getTime()
        ? "expired"
        : approval.status;
    if (status === "pending") return;
    if (status !== "approved") {
      stopParked(this.#deps.db, row.orgId, approvalId);
      finishScript(this.#deps, row.id, row.agentId, "stopped", {
        stdout: "",
        calls: [],
        error:
          status === "denied"
            ? "the owner denied the call the script was waiting on"
            : "the approval the script was waiting on expired",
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
    this.#deps.db
      .update(backgroundScripts)
      .set({ status: "running", approvalId: null, parkedId: null, updatedAt: this.#deps.now() })
      .where(eq(backgroundScripts.id, row.id))
      .run();
    void runSegment(this.#segments, row.id, agent, slot.release, { parkedId });
  }

  /** Whether a background script is parked on this approval. */
  waitsOn(approvalId: string): boolean {
    return (
      this.#deps.db
        .select({ id: backgroundScripts.id })
        .from(backgroundScripts)
        .where(
          and(eq(backgroundScripts.approvalId, approvalId), eq(backgroundScripts.status, "parked")),
        )
        .get() !== undefined
    );
  }

  /** Whether a parked script id belongs to a background script (heel resumes those, not the agent). */
  isParkedBackground(parkedId: string): boolean {
    return (
      this.#deps.db
        .select({ id: backgroundScripts.id })
        .from(backgroundScripts)
        .where(eq(backgroundScripts.parkedId, parkedId))
        .get() !== undefined
    );
  }

  /** Ends the background script parked on this approval (the approval page's Stop the script). */
  stopWaitingOn(approvalId: string): void {
    const row = this.#deps.db
      .select({ id: backgroundScripts.id, orgId: backgroundScripts.orgId })
      .from(backgroundScripts)
      .where(
        and(eq(backgroundScripts.approvalId, approvalId), eq(backgroundScripts.status, "parked")),
      )
      .get();
    if (row !== undefined) this.stop(row.id, row.orgId);
  }

  /** Stops a script, running or parked (the owner's Stop, a revoke). False when it wasn't going. */
  stop(id: string, orgId: string, reason = "stopped by its owner"): boolean {
    const row = this.#deps.db
      .select()
      .from(backgroundScripts)
      .where(and(eq(backgroundScripts.id, id), eq(backgroundScripts.orgId, orgId)))
      .get();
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
    return listActive(this.#deps.db, ids, by);
  }

  /** Stops every running script; called when heel shuts down. */
  async close(): Promise<void> {
    this.#closed = true;
    const running = [...this.#running.values()];
    for (const r of running) r.stopped = "heel shut down";
    await Promise.all(running.map((r) => r.worker.stop().catch(() => {})));
  }
}
