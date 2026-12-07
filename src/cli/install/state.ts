import type { LauncherState } from "./launcher.ts";
import type { Layout } from "./layout.ts";

/**
 * What's on the machine before `sudo heel install` changes anything.
 */
export interface InstallState {
  /** The person who ran sudo ($SUDO_USER) and their home; null when root logged in directly. */
  owner: { name: string; home: string } | null;
  group: { gid: number } | null;
  user: { uid: number; gid: number; home: string } | null;
  /** IDs other users and groups already have, read on macOS only, where heel picks from 450-499. */
  takenIds: { users: readonly number[]; groups: readonly number[] };
  home: { exists: boolean; owned: boolean; private: boolean; logs: boolean };
  /** Node in the install, from its headers: nothing there is run to find out. */
  node: { major: number; minor: number } | null;
  heelVersion: string | null;
  /**
   * Whether /opt/heel, its bin, node, cloudflared and heel's package are root's (true when
   * absent). A sample, not every file: heel install makes each one root's from the start.
   */
  installRootOwned: boolean;
  /** Whether only root can change /opt, which holds the install (true when absent). */
  installParentRootOnly: boolean;
  /** Whether the install has its own cloudflared, downloaded by heel install. */
  cloudflared: { installed: boolean };
  /** heel's data: the master key's SHA-256 (never shown), and what heel.yaml says. */
  system: { key: string | null; tunnel: boolean; mentionsOwner: boolean };
  /** An existing heel in the owner's ~/.heel. */
  ownerHeel: { dir: string; key: string | null; tunnel: boolean } | null;
  /** cloudflared's login certificate, which `heel init --approve-from cloudflare` needs. */
  cert: { owner: string | null; system: boolean };
  /** loaded: launchd or systemd has it; running: heel is up under it. */
  service: { text: string | null; loaded: boolean; running: boolean };
  /** The heel on the PATH, which runs the one in the install. */
  launcher: LauncherState;
}

/** Pure: `Key: value` from `dscl . -read`, or null. */
export function dsclValue(output: string, key: string): string | null {
  const match = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(output);
  return match?.[1]?.trim() ?? null;
}

/** Pure: the numbers in the second column of `dscl . -list /Users UniqueID`. */
export function listedIds(output: string): number[] {
  return output
    .split("\n")
    .map((line) => Number(line.trim().split(/\s+/)[1]))
    .filter((n) => Number.isInteger(n));
}

/** Pure: a `getent` line's fields (`name:x:uid:gid:gecos:home:shell`), or null. */
export function getentFields(output: string): string[] | null {
  const line = output.trim().split("\n")[0] ?? "";
  if (line === "") return null;
  return line.split(":");
}

/** Pure: Node's version from its `include/node/node_version.h`. */
export function nodeVersionFromHeader(
  text: string | null,
): { major: number; minor: number } | null {
  if (text === null) return null;
  const major = /#define NODE_MAJOR_VERSION (\d+)/.exec(text)?.[1];
  const minor = /#define NODE_MINOR_VERSION (\d+)/.exec(text)?.[1];
  if (major === undefined || minor === undefined) return null;
  return { major: Number(major), minor: Number(minor) };
}

/** What heel install was asked for, beside what it found. */
export interface InstallOptions {
  layout: Layout;
  /** The heel version to install (version.ts). */
  version: string;
  /** Node's name for this machine's CPU (`arm64`, `x64`). */
  arch: string;
  approveFrom: string | null;
  hostname: string | null;
  /** The agents' address on Cloudflare, for agents on other computers; null for none. */
  agentHostname: string | null;
}
