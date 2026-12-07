/**
 * Whether a file's mode lets anyone but its owner in. Windows has no mode
 * bits: Node reports every writable file as 0o666, and who can open it is
 * up to its folder's ACL, which heel install closes (ADR 0014). So on
 * Windows this says no, and the ACL does the job.
 */
export function openToOthers(mode: number, platform: string = process.platform): boolean {
  if (platform === "win32") return false;
  return (mode & 0o077) !== 0;
}
