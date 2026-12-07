import { parseJson } from "../../definitions/decode.ts";
import type { Failure } from "../../util/result.ts";
import type { Action } from "./actions.ts";
import type { InstallSystem } from "./system.ts";

/**
 * cloudflared from Cloudflare's own GitHub releases, checked against the
 * SHA-256 GitHub lists for the file, then put in the install by root. heel
 * runs this copy, never one from Homebrew or the owner's PATH, which the
 * owner (and so their agents) could have changed.
 */

export const CLOUDFLARED_RELEASE =
  "https://api.github.com/repos/cloudflare/cloudflared/releases/latest";
const DOWNLOADS = "https://github.com/cloudflare/cloudflared/releases/download/";

/** Pure: the release file for this OS and CPU: a .tgz on macOS, the bare binary on Linux. */
export function cloudflaredFile(os: "macos" | "linux", arch: string): string | null {
  const cpu = { x64: "amd64", arm64: "arm64" }[arch];
  if (cpu === undefined) return null;
  if (os === "macos") return `cloudflared-darwin-${cpu}.tgz`;
  return `cloudflared-linux-${cpu}`;
}

/** Pure: the file's download link and SHA-256 in GitHub's answer for the latest release; null when it isn't there. */
export function releaseAsset(
  text: string | null,
  file: string,
): { url: string; sha256: string; version: string } | null {
  const json = parseJson(text ?? "");
  if (!json.ok || typeof json.parsed !== "object" || json.parsed === null) return null;
  const release = json.parsed as {
    tag_name?: unknown;
    assets?: { name?: unknown; browser_download_url?: unknown; digest?: unknown }[];
  };
  const asset = (release.assets ?? []).find((a) => a.name === file);
  if (asset === undefined) return null;
  const url = String(asset.browser_download_url ?? "");
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(asset.digest ?? ""))?.[1];
  if (!url.startsWith(DOWNLOADS) || sha256 === undefined) return null;
  return { url, sha256, version: String(release.tag_name ?? "latest") };
}

type CloudflaredAction = Extract<Action, { kind: "cloudflared" }>;

type CloudflaredFailure = Failure<"cloudflared_download_failed" | "cloudflared_checksum_mismatch">;

function unreachable(what: string): CloudflaredFailure {
  return {
    ok: false,
    code: "cloudflared_download_failed",
    message: `Couldn't ${what}. Check this machine can reach github.com, then run this again.`,
  };
}

/** Downloads cloudflared into a root-only folder, checks it, and only then copies it to `dest`. */
export async function installCloudflared(
  sys: InstallSystem,
  action: CloudflaredAction,
): Promise<{ ok: true } | CloudflaredFailure> {
  const file = cloudflaredFile(action.os, action.arch);
  const asset = releaseAsset(await sys.fetchText(CLOUDFLARED_RELEASE), file ?? "");
  if (file === null || asset === null) {
    return unreachable(
      `find cloudflared for ${action.os}-${action.arch} in ${CLOUDFLARED_RELEASE}`,
    );
  }
  const dir = sys.tempDir();
  if (dir === null) return unreachable("make a folder to download cloudflared into");
  const download = `${dir}/${file}`;
  try {
    if (!(await sys.download(asset.url, download))) return unreachable(`download ${asset.url}`);
    if (sys.sha256(download) !== asset.sha256) {
      return {
        ok: false,
        code: "cloudflared_checksum_mismatch",
        message: `${file} doesn't match the SHA-256 GitHub lists for it, so heel install didn't use it. Run this again; if it keeps happening, something between you and github.com is changing the download.`,
      };
    }
    let binary = download;
    const steps: [string, string[]][] = [];
    if (file.endsWith(".tgz")) {
      // --no-same-owner: root runs what's inside, so it's root's from the start.
      steps.push([action.tar, ["-xzf", download, "-C", dir, "--no-same-owner"]]);
      binary = `${dir}/cloudflared`;
    }
    steps.push([action.cp, [binary, action.dest]], [action.chmod, ["755", action.dest]]);
    for (const [command, args] of steps) {
      const result = await sys.run(command, args);
      if (result.code !== 0) {
        return {
          ok: false,
          code: "cloudflared_download_failed",
          message: `${command} failed: ${result.output.trim().slice(0, 300)}`,
        };
      }
    }
    return { ok: true };
  } finally {
    await sys.run("/bin/rm", ["-rf", "--", dir]);
  }
}
