/**
 * Holding a call open until its person decides.
 *
 * heel keeps the request open, checking the decision every `pollMs`, and
 * answers as soon as it's made. A call no one decides within the window
 * answers `pending`, so a slow decision never leaves the agent hanging.
 *
 * While it waits, heel sends a notification every `beatMs`: a progress
 * notification when the client asked for progress, otherwise a log line.
 * The first one turns the response into an event stream, whose keep-alives
 * keep tunnels (Cloudflare closes an HTTP response with no bytes for 100 s)
 * and the client's idle timeout from closing it.
 */

export interface ApprovalWait {
  /** How long to hold a call for this client (its `clientInfo.name`); 0 doesn't hold. */
  windowMs: (clientName: string | null) => number;
  pollMs: number;
  /** How often to tell the client heel is still waiting. */
  beatMs: number;
}

/**
 * A client that stops waiting doesn't close the request, so heel holds a call
 * only as long as the client will read the answer: past that, an approved call
 * would run with no one to see it. Claude Code allows long calls (it closes a
 * remote one that sends nothing for 5 minutes; heel's notifications prevent
 * that), so it gets four minutes. Codex stops at 60 seconds unless
 * `tool_timeout_sec` is raised, and the MCP SDK's own clients at 60 by
 * default, so every other client gets 50.
 */
export const LONG_WAIT_MS = 240_000;
export const DEFAULT_WAIT_MS = 50_000;

export const DEFAULT_APPROVAL_WAIT: ApprovalWait = {
  windowMs: (clientName) => {
    if (clientName !== null && /^claude-code\b/i.test(clientName)) return LONG_WAIT_MS;
    return DEFAULT_WAIT_MS;
  },
  pollMs: 1_000,
  beatMs: 20_000,
};

/** Doesn't hold: answers at once. */
export const NO_APPROVAL_WAIT: ApprovalWait = { windowMs: () => 0, pollMs: 1_000, beatMs: 20_000 };

/** Tells the client heel is still waiting. */
export type Beat = () => Promise<void>;

/** What a held call needs from its request: the client going away, and a way to say it's still waiting. */
export interface Held {
  agentId: string;
  signal: AbortSignal;
  beat: Beat;
  /** When the call stops waiting (epoch ms). */
  until: number;
}

/**
 * Resolves true once `decided()` is true, false when the window ends or the
 * client goes away first. `decided` is checked before the first sleep, so a
 * decision already made answers at once.
 */
export async function waitFor(
  decided: () => boolean,
  options: { windowMs: number; pollMs: number; beatMs: number; signal: AbortSignal; beat?: Beat },
): Promise<boolean> {
  const started = Date.now();
  let nextBeat = 0;
  for (;;) {
    if (decided()) return true;
    const elapsed = Date.now() - started;
    if (options.signal.aborted || elapsed >= options.windowMs) return false;
    if (options.beat !== undefined && elapsed >= nextBeat) {
      nextBeat = elapsed + options.beatMs;
      // A client that can't take the notification still gets its answer.
      await options.beat().catch(() => {});
    }
    await sleep(Math.min(options.pollMs, options.windowMs - elapsed), options.signal);
  }
}

/** How many calls one agent may have held at once; more answer at once. */
export const MAX_HELD_PER_AGENT = 8;

/** One surface's held calls: each held until it's decided, at most MAX_HELD_PER_AGENT per agent. */
export function holder(approvalWait: ApprovalWait) {
  /** Calls held right now, per agent. */
  const heldCalls = new Map<string, number>();

  /**
   * Holds the request until `decided()` or the call's window ends;
   * true once decided. A script that asks twice shares one window.
   */
  async function hold(held: Held, decided: () => boolean): Promise<boolean> {
    if (!canHold(held)) return decided();
    heldCalls.set(held.agentId, (heldCalls.get(held.agentId) ?? 0) + 1);
    try {
      return await waitFor(decided, {
        windowMs: Math.max(0, held.until - Date.now()),
        pollMs: approvalWait.pollMs,
        beatMs: approvalWait.beatMs,
        signal: held.signal,
        beat: held.beat,
      });
    } finally {
      const left = (heldCalls.get(held.agentId) ?? 1) - 1;
      if (left === 0) heldCalls.delete(held.agentId);
      else heldCalls.set(held.agentId, left);
    }
  }

  /** Whether `hold` would hold this call: its window hasn't ended and its agent has a slot. */
  function canHold(held: Held): boolean {
    return held.until > Date.now() && (heldCalls.get(held.agentId) ?? 0) < MAX_HELD_PER_AGENT;
  }

  return { hold, canHold };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * What `heel_accounts` with `wait: true` says about its wait, ahead of the
 * lists. The setup prompt has the agent call it again until nothing waits,
 * so an answer with nothing new must not read as the owner's decision: one
 * that did read that way had an agent report the wait as returning at once.
 * A call heel couldn't hold at all says to pause first, or the agent loops.
 */
export type AccountsWait =
  | { outcome: "changed"; message: string }
  | { outcome: "nothing_changed"; waitedSeconds: number; message: string }
  | { outcome: "nothing_waiting"; message: string };

const CALL_AGAIN = 'call heel_accounts with {"wait": true} again';

export const ACCOUNTS_CHANGED: AccountsWait = {
  outcome: "changed",
  message: `Something changed while heel waited: accounts and waiting show where things stand now. A sign-in that failed says why on its account (signInFailed). If anything still waits, ${CALL_AGAIN}.`,
};

export const NOTHING_WAITING: AccountsWait = {
  outcome: "nothing_waiting",
  message: "Nothing you asked for is waiting for your owner, so heel answered at once.",
};

/** Pure: the answer for a wait that ended with nothing changed; `waitedMs` null when heel couldn't hold it. */
export function nothingChanged(waitedMs: number | null): AccountsWait {
  if (waitedMs === null) {
    return {
      outcome: "nothing_changed",
      waitedSeconds: 0,
      message: `heel couldn't hold this call open, and nothing has changed: your owner hasn't decided or signed in yet. Wait a minute, then ${CALL_AGAIN}.`,
    };
  }
  const seconds = Math.round(waitedMs / 1000);
  return {
    outcome: "nothing_changed",
    waitedSeconds: seconds,
    message: `Nothing changed in the ${secondsText(seconds)} heel waited: your owner hasn't decided or signed in yet, so this isn't their answer. To keep waiting, ${CALL_AGAIN}.`,
  };
}

function secondsText(seconds: number): string {
  if (seconds === 1) return "1 second";
  return `${seconds} seconds`;
}
