import type { Failure } from "../../../util/result.ts";
import {
  childEnv,
  heelCmd,
  heelPackageJson,
  nodeExe,
  sys32,
  type WindowsLayout,
  type WindowsRoots,
  windowsLayout,
  winswExe,
  winswXml,
} from "./layout.ts";
import type { WindowsSystem } from "./system.ts";

/** Where Windows keeps its programs; checked to exist, and used to run reg.exe. */
const SYSTEM32 = "C:\\Windows\\System32";

/** What's on the machine before `heel install` changes anything. */
export interface WindowsState {
  /** Running elevated: High Mandatory Level or above. */
  elevated: boolean;
  /** The account running heel install, and its profile folder as the registry has it. */
  sid: string | null;
  profile: string | null;
  /** `node --version` of the install's Node, like `v26.13.1`. */
  node: string | null;
  heelVersion: string | null;
  /** WinSW's SHA-256, and the XML beside it. */
  winsw: string | null;
  serviceXml: string | null;
  /** The `heel` heel install puts on the PATH, and whether its folder is on the machine's PATH. */
  launcher: string | null;
  onPath: boolean;
  service: { exists: boolean; running: boolean; account: string | null; sid: string | null };
  /** heel's data: closed means only SYSTEM, Administrators and the service can open it. */
  data: { exists: boolean; closed: boolean; key: string | null };
  /** An existing heel in the person's profile. */
  ownerHeel: { dir: string; key: string | null } | null;
}

/** Pure: a value from `reg.exe query … /v <name>`, or null. */
export function regValue(output: string, name: string): string | null {
  const match = new RegExp(`^\\s*${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.+?)\\s*$`, "mi").exec(output);
  return match?.[1] ?? null;
}

/** Pure: the SID from `whoami /user /fo csv /nh`. */
export function sidFrom(output: string): string | null {
  return /"(S-1-[\d-]+)"/.exec(output)?.[1] ?? null;
}

/** Pure: whether `whoami /groups` shows a High or System integrity level. */
export function elevatedFrom(output: string): boolean {
  return /S-1-16-(12288|16384)/.test(output);
}

/** Pure: a line's value from `sc.exe qc` or `sc.exe query`, like `SERVICE_START_NAME : NT SERVICE\heel`. */
export function scField(output: string, field: string): string | null {
  return new RegExp(`^\\s*${field}\\s*:\\s*(.+?)\\s*$`, "m").exec(output)?.[1] ?? null;
}

/**
 * Pure: whether an SDDL string is a protected DACL (nothing inherited) that
 * grants SYSTEM, Administrators and `serviceSid` full control, and nothing
 * to anyone else.
 */
export function closedSddl(sddl: string, serviceSid: string): boolean {
  const dacl = /D:([A-Z]*)((?:\([^)]*\))*)/.exec(sddl);
  if (dacl === null || !(dacl[1] ?? "").includes("P")) return false;
  const aces = [...(dacl[2] ?? "").matchAll(/\(([^)]*)\)/g)].map((m) => (m[1] ?? "").split(";"));
  const allowed = new Set(["SY", "BA", serviceSid]);
  const seen = new Set<string>();
  for (const [type, , rights, , , sid] of aces) {
    if (type !== "A" || sid === undefined || !allowed.has(sid)) return false;
    if (rights === "FA") seen.add(sid);
  }
  return seen.size === allowed.size;
}

async function reg(sys: WindowsSystem, key: string, name: string): Promise<string | null> {
  const env = { SystemRoot: "C:\\Windows" };
  const result = await sys.run(`${SYSTEM32}\\reg.exe`, ["query", key, "/v", name], env);
  if (result.code !== 0) return null;
  return regValue(result.output, name);
}

/** Program Files and ProgramData, from the registry; never `%ProgramData%`, which the caller can set. */
export async function windowsRoots(
  sys: WindowsSystem,
): Promise<({ ok: true } & WindowsRoots) | Failure<"no_roots">> {
  const programFiles = await reg(
    sys,
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
    "ProgramFilesDir",
  );
  const data = await reg(
    sys,
    "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList",
    "ProgramData",
  );
  if (programFiles === null || data === null || !sys.exists(SYSTEM32)) {
    return {
      ok: false,
      code: "no_roots",
      message: `heel install couldn't read where Windows keeps programs and data from the registry, or ${SYSTEM32} isn't there.`,
    };
  }
  const drive = programFiles.slice(0, 2);
  const programData = data.replace(/%SystemDrive%/i, drive);
  return { ok: true, programFiles, programData, system32: SYSTEM32 };
}

async function output(
  sys: WindowsSystem,
  layout: WindowsLayout,
  exe: string,
  args: readonly string[],
  env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  return sys.run(exe, args, { ...childEnv(layout), ...env });
}

function versionIn(text: string | null): string | null {
  return /"version"\s*:\s*"([^"]+)"/.exec(text ?? "")?.[1] ?? null;
}

export async function probeWindows(sys: WindowsSystem, roots: WindowsRoots): Promise<WindowsState> {
  const layout = windowsLayout(roots);
  const whoUser = await output(sys, layout, sys32(layout, "whoami.exe"), [
    "/user",
    "/fo",
    "csv",
    "/nh",
  ]);
  const whoGroups = await output(sys, layout, sys32(layout, "whoami.exe"), [
    "/groups",
    "/fo",
    "csv",
    "/nh",
  ]);
  const sid = sidFrom(whoUser.output);
  let profile: string | null = null;
  if (sid !== null) {
    const key = `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${sid}`;
    profile = await reg(sys, key, "ProfileImagePath");
  }
  let node: string | null = null;
  if (sys.exists(nodeExe(layout))) {
    const ran = await output(sys, layout, nodeExe(layout), ["--version"]);
    if (ran.code === 0) node = ran.output.trim();
  }
  const sc = sys32(layout, "sc.exe");
  const qc = await output(sys, layout, sc, ["qc", layout.service]);
  const query = await output(sys, layout, sc, ["query", layout.service]);
  const showsid = await output(sys, layout, sc, ["showsid", layout.service]);
  const serviceSid = /SERVICE SID:\s*(S-1-5-80-[\d-]+)/.exec(showsid.output)?.[1] ?? null;
  let closed = false;
  if (sys.exists(layout.data) && serviceSid !== null) {
    const ps = sys32(layout, "WindowsPowerShell\\v1.0\\powershell.exe");
    const acl = await output(
      sys,
      layout,
      ps,
      ["-NoProfile", "-NonInteractive", "-Command", "(Get-Acl -LiteralPath $env:HEEL_PATH).Sddl"],
      { HEEL_PATH: layout.data },
    );
    closed = acl.code === 0 && closedSddl(acl.output.trim(), serviceSid);
  }
  let ownerHeel: WindowsState["ownerHeel"] = null;
  if (profile !== null && sys.exists(`${profile}\\.heel`)) {
    ownerHeel = { dir: `${profile}\\.heel`, key: sys.sha256(`${profile}\\.heel\\master.key`) };
  }
  const machinePath = await reg(
    sys,
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
    "Path",
  );
  const bin = heelCmd(layout).slice(0, heelCmd(layout).lastIndexOf("\\")).toLowerCase();
  const onPath = (machinePath ?? "").split(";").some((dir) => dir.trim().toLowerCase() === bin);
  return {
    elevated: elevatedFrom(whoGroups.output),
    launcher: sys.readText(heelCmd(layout)),
    onPath,
    sid,
    profile,
    node,
    heelVersion: versionIn(sys.readText(heelPackageJson(layout))),
    winsw: sys.sha256(winswExe(layout)),
    serviceXml: sys.readText(winswXml(layout)),
    service: {
      exists: qc.code === 0,
      running: /\bRUNNING\b/.test(scField(query.output, "STATE") ?? ""),
      account: scField(qc.output, "SERVICE_START_NAME"),
      sid: serviceSid,
    },
    data: {
      exists: sys.exists(layout.data),
      closed,
      key: sys.sha256(`${layout.data}\\master.key`),
    },
    ownerHeel,
  };
}
