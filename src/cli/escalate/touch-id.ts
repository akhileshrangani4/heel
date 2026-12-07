import type { Host } from "./host.ts";

/**
 * Touch ID for sudo on a Mac. heel asks sudo for the password on every admin
 * command and keeps no cached login (ADR 0012), so a fingerprint makes that
 * a tap. macOS 14 and later ship a template for it in a file system updates
 * keep; earlier versions and other systems get nothing here (the docs cover
 * Linux, where it differs by distro).
 */

const TEMPLATE = "/etc/pam.d/sudo_local.template";
const ON = /^\s*auth\s+\S+\s+pam_tid\.so\b/m;

/** The line that turns it on, from macOS's own template. */
export const TOUCH_ID_LINE = `sed 's/^#auth/auth/' ${TEMPLATE} | sudo tee /etc/pam.d/sudo_local >/dev/null`;

/** Pure: whether this Mac could use Touch ID for sudo and doesn't yet. */
export function touchIdOff(host: Pick<Host, "platform" | "readText">): boolean {
  if (host.platform !== "darwin" || host.readText(TEMPLATE) === null) return false;
  return ![host.readText("/etc/pam.d/sudo_local"), host.readText("/etc/pam.d/sudo")].some(
    (text) => text !== null && ON.test(text),
  );
}
