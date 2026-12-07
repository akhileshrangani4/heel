import { type CliIo, RefusedError } from "./common.ts";
import { systemHeel } from "./escalate/host.ts";

/**
 * heel doesn't serve as the person's own account: their agents run as that
 * account too, so they could read its master key, change its rules and
 * replace what it runs. `heel serve`, `heel start` and `heel restart` refuse
 * unless the person says `--as-me` (development, tests, CI). heel's own user,
 * root and the container image run as before (I-84). On Windows, where heel
 * has no account of its own yet (#433), every heel runs as a person.
 */

/** Pure: whether `uid` is a person's own account, the kind agents run as: not root, not a system or role account. */
export function isPersonUid(platform: string, uid: number): boolean {
  if (platform === "darwin") return uid >= 500;
  if (platform === "linux") return uid >= 1000;
  return false;
}

/** Whether a heel started from this process would run as the person who typed it. */
export function servesAsPerson(io: CliIo): boolean {
  if (io.host === undefined || io.env["HEEL_CONTAINER"] === "1") return false;
  // heel can't run as its own account on Windows yet (#433), so any heel there runs as a person.
  if (io.host.platform === "win32") return true;
  return isPersonUid(io.host.platform, io.host.uid);
}

/** ` --as-me` for a hint to start heel, where heel would otherwise refuse. */
export function asMeFlag(io: CliIo): string {
  if (!servesAsPerson(io)) return "";
  return " --as-me";
}

/** Refuses `heel <command>` as the person's own account, unless they said `--as-me`. */
export function refuseAsPerson(io: CliIo, command: string, asMe: boolean | undefined): void {
  if (asMe === true || io.host === undefined || !servesAsPerson(io)) return;
  const system = systemHeel(io.host);
  const anyway = `To run one as you anyway, for development or tests: heel ${command} --as-me`;
  if (system !== null) {
    const { user, home } = system.layout;
    throw new RefusedError(
      `heel already runs as its own user, ${user}, from ${home}: heel status shows it. ${anyway}, with HEEL_HOME set to its folder.`,
    );
  }
  const risk = "your agents run as you too, so they could read its master key and change its rules";
  if (io.host.platform === "win32") {
    throw new RefusedError(
      `heel won't run as you without --as-me: ${risk}. heel can't run as its own account on Windows yet (https://github.com/akhileshrangani4/heel/issues/433). To run it as you anyway, knowing that: heel ${command} --as-me`,
    );
  }
  throw new RefusedError(
    `heel won't run as you: ${risk}. Set it up as its own user instead: sudo heel install (it moves a heel in ~/.heel). ${anyway}`,
  );
}
