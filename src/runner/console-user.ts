/**
 * Whether heel runs as the person logged in at the Mac. Seatbelt doesn't
 * mediate `sysctl` `KERN_PROCARGS2`, so a sandboxed program can read the
 * command line and environment of every other program of heel's user. Run
 * as the logged-in user, that is their terminals' and apps' environments,
 * with whatever API keys and tokens those hold. heel can't stop it; it says
 * so at startup and in `heel status`, and the docs say to run heel as its
 * own macOS user.
 */
import { statSync } from "node:fs";

/** Who is logged in at the Mac's screen: the owner of `/dev/console`, root when nobody is. */
export function consoleOwner(): number | undefined {
  return statSync("/dev/console", { throwIfNoEntry: false })?.uid;
}

/** heel's uid and the console's owner, injectable so the decision is testable. */
export interface MacUsers {
  readonly uid: number | undefined;
  readonly consoleUid: number | undefined;
}

export function macUsers(): MacUsers {
  return { uid: process.getuid?.(), consoleUid: consoleOwner() };
}

export const SAME_USER_WARNING =
  "heel runs as the user logged in at this Mac, so a sandboxed program can read the command line and environment of that user's other programs (API keys in a terminal or an app, say). Run heel as its own macOS user: https://useheel.dev/docs/running#run-heel-as-its-own-user-on-a-mac";

/** Pure: the warning when heel runs as the logged-in user (not root, when nobody is). */
export function sameUserWarning(users: MacUsers): string | undefined {
  const { uid, consoleUid } = users;
  if (uid === undefined || consoleUid === undefined || uid === 0 || uid !== consoleUid) {
    return undefined;
  }
  return SAME_USER_WARNING;
}
