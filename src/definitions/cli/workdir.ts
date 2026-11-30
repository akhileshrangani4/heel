import { access, realpath } from "node:fs/promises";
import { accessFix, heelUserName, isAccessError, OPEN_DIRECTORY } from "../../gateway/heel-user.ts";
import { hasErrnoCode } from "../../util/errno.ts";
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

/** What an agent is told when heel's user can't open the directory. */
function unreadable(): string {
  return (
    `heel's machine can't open this directory: heel runs as its own user (${heelUserName()}), ` +
    "which has no access to it. Tell your user; proposing it as a workdir or retrying won't help. " +
    accessFix()
  );
}

/**
 * The directory a `heel run` command asked for, symlinks resolved, once
 * heel's user can open it. A path that isn't there (ENOENT) and one heel's
 * user can't open (EACCES, EPERM) say so; any other failure reads as a
 * directory the agent may not use. Each is a refusal: nothing runs.
 */
export async function resolveWorkdir(
  cwd: string,
): Promise<
  | { ok: true; dir: string }
  | Failure<"workdir_missing" | "workdir_unreadable" | "workdir_not_allowed">
> {
  try {
    const dir = await realpath(cwd);
    await access(dir, OPEN_DIRECTORY);
    return { ok: true, dir };
  } catch (error) {
    if (hasErrnoCode(error, "ENOENT")) {
      return { ok: false, code: "workdir_missing", message: MISSING };
    }
    if (isAccessError(error)) {
      return { ok: false, code: "workdir_unreadable", message: unreadable() };
    }
    return { ok: false, code: "workdir_not_allowed", message: WORKDIR_HINT };
  }
}
