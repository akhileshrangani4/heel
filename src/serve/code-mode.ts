import { CodemodeHost, type CodemodeHostOptions, HostedCodeWorker } from "../codemode/hosted.ts";
import { CodemodeLanes } from "../codemode/lanes.ts";
import { SandboxedCodeWorker } from "../codemode/sandboxed.ts";
import { type CodeModeCheck, checkCodeMode } from "../codemode/self-test.ts";
import type { CodeWorker } from "../codemode/worker.ts";
import type { Logger } from "../log.ts";
import type { SandboxProbe } from "../runner/index.ts";
import type { Closer } from "./closers.ts";

/**
 * Code mode everywhere, and heel never loads Monty itself: each script in its own
 * worker under bubblewrap where that runs, otherwise on a locked-down helper
 * running Monty as WebAssembly, one per agent (a lane), a few at a time.
 */
export function codeModeWorkers(
  sandbox: SandboxProbe,
  /** heel's install directory (the repo root): mounted read-only into the code-mode worker. */
  installDir: string,
  log: Logger,
): {
  codeWorker: (agentId: string) => CodeWorker;
  check: CodeModeCheck;
  closeHelper: Closer | null;
} {
  let codeWorker: (agentId: string) => CodeWorker;
  let closeHelper: Closer | null = null;
  // A one-line script now, on a worker of its own, so code mode that can't run here is in the
  // log and `heel status` before an agent finds out (codemode/self-test.ts).
  let check: CodeModeCheck;
  if (sandbox.ok) {
    const host = sandbox.host;
    codeWorker = () => new SandboxedCodeWorker({ host, installDir });
    check = checkCodeMode({
      worker: new SandboxedCodeWorker({ host, installDir }),
      log,
    });
  } else {
    const helper: CodemodeHostOptions = {
      installDir,
      onExit: (exit) =>
        log.warn(
          { code: exit.code, signal: exit.signal, detail: exit.detail },
          "code-mode helper exited; its running scripts failed",
        ),
    };
    // Making the lanes starts nothing: a helper process starts on an agent's first script.
    const lanes = new CodemodeLanes(helper);
    closeHelper = () => lanes.close();
    codeWorker = (agentId) => lanes.worker(agentId);
    // The check's helper is its own, closed once it's done: it's never an agent's lane.
    const probe = new CodemodeHost(helper);
    check = checkCodeMode({
      worker: new HostedCodeWorker(probe),
      log,
      release: () => probe.close(),
    });
  }
  return { codeWorker, check, closeHelper };
}
