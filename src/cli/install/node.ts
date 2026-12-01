import type { Failure } from "../../util/result.ts";
import type { Action } from "./actions.ts";
import type { InstallSystem } from "./system.ts";

/** Node 26 from nodejs.org, where heel install gets the Node heel runs on. */
export const NODE_DIST = "https://nodejs.org/dist/latest-v26.x";

/** Pure: the `.tar.gz` for this OS and CPU in SHASUMS256.txt, with its SHA-256; null when it isn't listed. */
export function nodeTarball(
  sums: string,
  os: string,
  arch: string,
): { file: string; sha256: string } | null {
  for (const line of sums.split("\n")) {
    const [sha256, file] = line.trim().split(/\s+/);
    if (sha256 === undefined || file === undefined) continue;
    if (/^[0-9a-f]{64}$/.test(sha256) && file === `node-${versionOf(file)}-${os}-${arch}.tar.gz`) {
      return { file, sha256 };
    }
  }
  return null;
}

function versionOf(file: string): string {
  return /^node-(v26\.\d+\.\d+)-/.exec(file)?.[1] ?? "none";
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Pure: `text` with every absolute path into `from` pointing into `to`
 * instead. `from` must end there or go on with `/`, so `~/.heel2` is left alone.
 */
export function rewriteHomePath(text: string, from: string, to: string): string {
  return text.replace(new RegExp(`${escapeRegExp(from)}(?=$|[/"'\\s])`, "gm"), to);
}

type NodeAction = Extract<Action, { kind: "node" }>;

/**
 * Downloads Node into a root-only folder, checks it against nodejs.org's
 * SHA-256 list, and only then unpacks it into the install. A mismatch
 * unpacks nothing.
 */
export async function installNode(
  sys: InstallSystem,
  action: NodeAction,
): Promise<{ ok: true } | Failure<"node_download_failed" | "node_checksum_mismatch">> {
  const sums = await sys.fetchText(`${NODE_DIST}/SHASUMS256.txt`);
  const tarball = nodeTarball(sums ?? "", action.os, action.arch);
  const dir = sys.tempDir();
  if (tarball === null || dir === null) {
    return {
      ok: false,
      code: "node_download_failed",
      message: `Couldn't find Node 26 for ${action.os}-${action.arch} at ${NODE_DIST}. Check this machine can reach nodejs.org, then run this again.`,
    };
  }
  const dest = `${dir}/${tarball.file}`;
  try {
    if (!(await sys.download(`${NODE_DIST}/${tarball.file}`, dest))) {
      return {
        ok: false,
        code: "node_download_failed",
        message: `Couldn't download ${NODE_DIST}/${tarball.file}. Check this machine can reach nodejs.org, then run this again.`,
      };
    }
    if (sys.sha256(dest) !== tarball.sha256) {
      return {
        ok: false,
        code: "node_checksum_mismatch",
        message: `${tarball.file} doesn't match nodejs.org's SHA-256, so heel install didn't use it. Run this again; if it keeps happening, something between you and nodejs.org is changing the download.`,
      };
    }
    // --no-same-owner: the archive's files belong to its builder (501 on a Mac, 1000 on
    // Linux), often the owner's own ID. Root runs this Node next, so it's root's from the start.
    const untar = ["-xzf", dest, "-C", action.prefix, "--strip-components", "1", "--no-same-owner"];
    for (const [command, args] of [
      [action.mkdir, ["-p", action.prefix]],
      [action.tar, untar],
    ] as const) {
      const result = await sys.run(command, args);
      if (result.code !== 0) {
        return {
          ok: false,
          code: "node_download_failed",
          message: `${command} failed: ${result.output.trim().slice(0, 300)}`,
        };
      }
    }
    return { ok: true };
  } finally {
    await sys.run("/bin/rm", ["-rf", "--", dir]);
  }
}
