/**
 * Pure helpers for running heel elevated on Windows (ADR 0014, 0016): who
 * may change a file, from its security descriptor, and how a list of
 * arguments becomes one Windows command line.
 */

/** SYSTEM, Administrators and TrustedInstaller: who may change what runs elevated. */
const ADMINS = new Set([
  "SY",
  "BA",
  "S-1-5-18",
  "S-1-5-32-544",
  "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
]);

/** Rights that only read or run. */
const READ_ONLY = new Set(["FR", "FX", "GR", "GX", "RC"]);

/** Write data, append, write extended attributes, delete child, write attributes, delete, change the ACL or owner, generic write or all. */
const WRITE_BITS =
  0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;

function onlyReads(rights: string): boolean {
  if (/^0x[0-9a-f]+$/i.test(rights)) return (Number.parseInt(rights, 16) & WRITE_BITS) === 0;
  const tokens = rights.match(/.{2}/g) ?? [];
  return tokens.length > 0 && tokens.every((token) => READ_ONLY.has(token));
}

/**
 * Pure: who, besides SYSTEM, Administrators and TrustedInstaller, owns
 * `sddl`'s file or may change it; null when no one. An ACE that only
 * passes to children (`IO`) doesn't apply to the file itself. Fails closed:
 * a descriptor this can't read names itself.
 */
export function changeableByOthers(sddl: string): string | null {
  const owner = /O:([A-Z]{2}|S-1-[\d-]+)/.exec(sddl)?.[1];
  if (owner === undefined) return "an unreadable owner";
  if (!ADMINS.has(owner)) return owner;
  const dacl = /D:[A-Z]*((?:\([^)]*\))*)/.exec(sddl);
  if (dacl === null) return "an unreadable access list";
  for (const ace of (dacl[1] ?? "").matchAll(/\(([^)]*)\)/g)) {
    const [type, flags = "", rights = "", , , sid = ""] = (ace[1] ?? "").split(";");
    if (type === "D") continue;
    if (flags.includes("IO")) continue;
    if (ADMINS.has(sid) || onlyReads(rights)) continue;
    return sid;
  }
  return null;
}

/**
 * Pure: one argument as Windows programs built with the C runtime, Node
 * among them, read it back: quoted when it has a space, tab or quote, with
 * each quote and the backslashes before it escaped.
 */
export function windowsArg(arg: string): string {
  if (arg !== "" && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const char of arg) {
    if (char === "\\") {
      slashes++;
      continue;
    }
    if (char === '"') out += `${"\\".repeat(slashes * 2 + 1)}"`;
    else out += `${"\\".repeat(slashes)}${char}`;
    slashes = 0;
  }
  return `${out}${"\\".repeat(slashes * 2)}"`;
}

/** Pure: a whole command line's arguments, for `Start-Process -ArgumentList`. */
export function windowsCommandLine(args: readonly string[]): string {
  return args.map(windowsArg).join(" ");
}
