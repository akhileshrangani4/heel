import type { Failure } from "../../../util/result.ts";
import { NODE_DIST } from "../node.ts";
import { childEnv, sys32, WINSW, type WindowsLayout } from "./layout.ts";
import type { WindowsSystem } from "./system.ts";

type Downloaded = { ok: true } | Failure<"download_failed" | "checksum_mismatch">;

/** Pure: the Windows zip for this CPU in SHASUMS256.txt, with its SHA-256; null when it isn't listed. */
export function nodeZip(sums: string, arch: string): { file: string; sha256: string } | null {
  for (const line of sums.split("\n")) {
    const [sha256, file] = line.trim().split(/\s+/);
    if (sha256 === undefined || file === undefined || !/^[0-9a-f]{64}$/.test(sha256)) continue;
    if (new RegExp(`^node-v26\\.\\d+\\.\\d+-win-${arch}\\.zip$`).test(file))
      return { file, sha256 };
  }
  return null;
}

/** The folder holding `path`: Program Files for the install, which only Administrators can write. */
function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("\\"));
}

/**
 * Downloads `url` into a new folder inside `parent`, checks it, then hands
 * it to `use`; the folder goes after.
 */
async function checked(
  sys: WindowsSystem,
  parent: string,
  url: string,
  sha256: string,
  use: (file: string) => Promise<Downloaded>,
): Promise<Downloaded> {
  const dir = sys.tempDir(parent);
  if (dir === null) {
    return {
      ok: false,
      code: "download_failed",
      message: `Couldn't make a folder to download into in ${parent}.`,
    };
  }
  try {
    const file = `${dir}\\${url.slice(url.lastIndexOf("/") + 1)}`;
    if (!(await sys.download(url, file))) {
      return {
        ok: false,
        code: "download_failed",
        message: `Couldn't download ${url}. Check this machine can reach it, then run this again.`,
      };
    }
    if (sys.sha256(file) !== sha256) {
      return {
        ok: false,
        code: "checksum_mismatch",
        message: `${url} doesn't match its SHA-256, so heel install didn't use it. Run this again; if it keeps happening, something between you and the download is changing it.`,
      };
    }
    return await use(file);
  } finally {
    sys.removeTree(dir);
  }
}

/** Node 26 from nodejs.org, checked against its SHA-256 list, then unpacked into `dest`. */
export async function installWindowsNode(
  sys: WindowsSystem,
  layout: WindowsLayout,
  arch: string,
  dest: string,
): Promise<Downloaded> {
  const sums = await sys.fetchText(`${NODE_DIST}/SHASUMS256.txt`);
  const zip = nodeZip(sums ?? "", arch);
  if (zip === null) {
    return {
      ok: false,
      code: "download_failed",
      message: `Couldn't find Node 26 for win-${arch} at ${NODE_DIST}. Check this machine can reach nodejs.org, then run this again.`,
    };
  }
  // dest is the new install folder, so its parent is Program Files.
  return checked(sys, parentOf(dest), `${NODE_DIST}/${zip.file}`, zip.sha256, async (file) => {
    const tar = sys32(layout, "tar.exe");
    const result = await sys.run(
      tar,
      ["-xf", file, "-C", dest, "--strip-components", "1"],
      childEnv(layout),
    );
    if (result.code === 0) return { ok: true };
    return {
      ok: false,
      code: "download_failed",
      message: `tar.exe couldn't unpack ${zip.file}: ${result.output.trim().slice(0, 300)}`,
    };
  });
}

/** WinSW at the version heel pins, checked against the SHA-256 in heel's source (ADR 0015). */
export async function installWinsw(
  sys: WindowsSystem,
  arch: "x64" | "arm64",
  dest: string,
): Promise<Downloaded> {
  const asset = WINSW.assets[arch];
  // dest is a file in the install folder, so Program Files is two up.
  return checked(
    sys,
    parentOf(parentOf(dest)),
    `${WINSW.release}/${asset.file}`,
    asset.sha256,
    async (file) => {
      const copied = sys.copyFile(file, dest);
      if (copied.ok) return { ok: true };
      return { ok: false, code: "download_failed", message: copied.message };
    },
  );
}
