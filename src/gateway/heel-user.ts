import { constants } from "node:fs";
import { userInfo } from "node:os";
import { hasErrnoCode } from "../util/errno.ts";

/** What a directory needs for heel's user to work in it: list it and enter it. */
export const OPEN_DIRECTORY = constants.R_OK | constants.X_OK;

/** Where the steps for an own-user Mac say how to let heel's user into a project. */
export const MAC_ACCESS_DOCS = "https://useheel.dev/docs/running#let-heel-run-work-in-a-project";

/** True for a permission error: the path may exist, but heel's user can't open it. */
export function isAccessError(error: unknown): boolean {
  return hasErrnoCode(error, "EACCES") || hasErrnoCode(error, "EPERM");
}

/** heel's OS user by name, or by uid when it has no name (Docker with a bare `--user`). */
export function heelUserName(): string {
  const uid = process.getuid?.();
  try {
    return userInfo().username;
  } catch {
    return `uid ${uid ?? "unknown"}`;
  }
}

/** How the owner lets heel's user open a directory, for the platform heel runs on. */
export function accessFix(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return `To give it access: ${MAC_ACCESS_DOCS}`;
  return "Give heel's user read access to it, and write access for commands that write.";
}

/** Why heel's user can't use a directory, and the fix. */
export function cantOpenReason(platform: NodeJS.Platform = process.platform): string {
  return `heel's user (${heelUserName()}) can't open it. ${accessFix(platform)}`;
}
