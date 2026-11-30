import { realpath } from "node:fs/promises";
import type { Failure } from "../../util/result.ts";

/** What an agent is told when heel run's directory isn't one of its workdirs. */
export const WORKDIR_HINT =
  "This directory isn't one of your workdirs for heel run. To ask for it, call heel_propose_rules " +
  "with workdirs: [{ path, why }]; your owner adds it with a passkey. A new proposal replaces your " +
  "earlier one that's still waiting, so include anything from it you still need.";

/** What an agent is told when heel's machine has nothing at that path. */
const MISSING =
  "This directory doesn't exist on heel's machine. heel run runs the command there, at the same " +
  "path, so the project must be on heel's machine too. Tell your user; proposing it as a workdir won't help.";

/**
 * The directory a `heel run` command asked for, symlinks resolved. Only a
 * path that isn't there (ENOENT) says so; any other failure reads as a
 * directory the agent may not use.
 */
export async function resolveWorkdir(
  cwd: string,
): Promise<{ ok: true; dir: string } | Failure<"workdir_missing" | "workdir_not_allowed">> {
  try {
    return { ok: true, dir: await realpath(cwd) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: false, code: "workdir_missing", message: MISSING };
    }
    return { ok: false, code: "workdir_not_allowed", message: WORKDIR_HINT };
  }
}
