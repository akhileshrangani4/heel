import type { Failure } from "../../util/result.ts";
import { newer } from "../update.ts";
import type { Layout } from "./layout.ts";

/**
 * Pure: the version in npm's answer for heel's latest, only when it's a
 * plain release (1.2.3): root's npm installs `useheel@<it>`, and anything
 * more could name somewhere else to install from.
 */
export function releaseIn(text: string | null): string | null {
  const version = /"version"\s*:\s*"([^"]*)"/.exec(text ?? "")?.[1] ?? "";
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  return version;
}

export interface VersionInput {
  /** This heel's version. */
  running: string;
  /** The version in the install, or null when there's none. */
  installed: string | null;
  /** Whether this heel is the install's own, run through the launcher. */
  fromInstall: boolean;
  /** npm's newest release, asked only by the install's own heel; null when npm didn't say. */
  latest: string | null;
}

/**
 * Pure: the heel `sudo heel install` puts in the install. The install's own
 * heel moves it to npm's newest, so that's how it's upgraded. Any other heel
 * installs itself, as it does to set heel up, but never moves the install
 * back to an older heel.
 */
export function pickVersion(
  layout: Layout,
  input: VersionInput,
): { ok: true; version: string; note: string | null } | Failure<"install_newer"> {
  const { running, installed, latest } = input;
  if (input.fromInstall) {
    if (latest === null) {
      const note = `Couldn't ask npm for the newest heel, so heel in ${layout.prefix} stays at ${running}.`;
      return { ok: true, version: running, note };
    }
    let version = running;
    if (newer(latest, running)) version = latest;
    return { ok: true, version, note: null };
  }
  if (installed !== null && newer(installed, running)) {
    return {
      ok: false,
      code: "install_newer",
      message: `heel in ${layout.prefix} is ${installed}, newer than this heel (${running}), and heel install never moves it back. Run the heel on your PATH instead: sudo ${layout.launcher} install`,
    };
  }
  return { ok: true, version: running, note: null };
}
