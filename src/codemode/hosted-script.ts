/**
 * What heel keeps about one script while the code-mode helper runs it
 * (hosted.ts), and how each step reaches whoever is waiting for it.
 */
import { isFinal, type WireStep } from "./protocol.ts";

/** What heel keeps about one script while the helper runs it. */
export interface HostedScript {
  stdout: (text: string) => void;
  /** Settles the step heel is waiting for, if it is waiting for one. */
  awaitingStep: ((step: WireStep) => void) | null;
  /** Set once the script is over; every later step asked of it is this one. */
  finalStep: WireStep | null;
  /**
   * The final step came from the helper, so the helper is already discarding
   * the script's idle worker and `stop` has nothing to ask it or wait for.
   */
  endedInHelper: boolean;
  /** The script's own time limit: a stopped script's worker is gone by then. */
  timeLimitMs: number;
  /** Set once heel stops the script; settles when its worker is gone. */
  stopping: Promise<void> | null;
  /** Settles `stopping`: the helper said `ended`, the helper died, or heel is closing. */
  workerGone: (() => void) | null;
}

/** How long past a script's time limit heel waits for its worker to go before restarting the helper. */
export const STOP_SLACK_MS = 10_000;
/** How long past a script's time limit heel waits for any one step before giving up on the script. */
const STEP_SLACK_MS = 10_000;
/** The longest delay a Node timer takes; past it, setTimeout fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export const timerMs = (ms: number) => Math.min(Math.max(0, ms), MAX_TIMER_MS);

const failed = (error: string): WireStep => ({ kind: "failed", error });

/** Hands a step to whoever is waiting for it; a step that isn't a call is the script's last. */
export function deliver(
  scripts: ReadonlyMap<string, HostedScript>,
  id: string,
  step: WireStep,
): void {
  const script = scripts.get(id);
  if (script === undefined) return;
  if (isFinal(step)) script.finalStep = step;
  const settle = script.awaitingStep;
  script.awaitingStep = null;
  settle?.(step);
}

/** Ends a script from heel's side. One that already ended keeps the step it ended with. */
export function endWith(
  scripts: ReadonlyMap<string, HostedScript>,
  id: string,
  error: string,
): void {
  const script = scripts.get(id);
  if (script === undefined) return;
  script.finalStep ??= failed(error);
  deliver(scripts, id, script.finalStep);
}

/**
 * Sends one message for a script (`send`) and waits for the step that answers it.
 * A step that doesn't come within the script's time limit (plus slack) ends
 * the script: whoever made it then stops it, which frees its worker.
 */
export function nextStep(
  scripts: ReadonlyMap<string, HostedScript>,
  id: string,
  send: () => void,
): Promise<WireStep> {
  const script = scripts.get(id);
  if (script === undefined) return Promise.resolve(failed("the script was stopped"));
  return new Promise<WireStep>((resolve) => {
    if (script.finalStep !== null) return resolve(script.finalStep);
    const deadline = setTimeout(
      () => endWith(scripts, id, "the script didn't answer in time"),
      timerMs(script.timeLimitMs + STEP_SLACK_MS),
    );
    script.awaitingStep = (step) => {
      clearTimeout(deadline);
      resolve(step);
    };
    try {
      send();
    } catch (error) {
      endWith(scripts, id, `code mode couldn't start: ${messageOf(error)}`);
    }
  });
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return `${error}`;
}
