/**
 * Where `heel install` puts heel on Windows (ADR 0014, 0015): its programs
 * in Program Files, which only Administrators change, its data in
 * ProgramData, closed to all but SYSTEM, Administrators and heel's own
 * virtual service account. The folders come from the registry, never from
 * the caller's environment, which an agent running as them could set.
 */

/** WinSW runs heel as a service. It isn't signed, so heel pins it by its SHA-256 (ADR 0015). */
export const WINSW = {
  version: "2.14.2",
  release: "https://github.com/winsw/winsw/releases/download/v2.14.2",
  assets: {
    x64: {
      file: "WinSW-x64.exe",
      sha256: "77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448",
    },
    arm64: {
      file: "WinSW-arm64.exe",
      sha256: "064557d9dc462d74b4e95cda12e0ceceb4be88a8d964723137b703433302a903",
    },
  },
} as const;

/** The Windows system folders, read from the registry. */
export interface WindowsRoots {
  /** `C:\Program Files` */
  programFiles: string;
  /** `C:\ProgramData` */
  programData: string;
  /** `C:\Windows\System32` */
  system32: string;
}

export interface WindowsLayout {
  /** Node, heel and WinSW: Administrators' and SYSTEM's to change. */
  programs: string;
  /** heel's home: its data, master key, pipe key and logs. */
  data: string;
  /** The service's name, which is also its virtual account's. */
  service: string;
  /** The account the service runs as. */
  account: string;
  system32: string;
}

export function windowsLayout(roots: WindowsRoots): WindowsLayout {
  return {
    programs: `${roots.programFiles}\\heel`,
    data: `${roots.programData}\\heel`,
    service: "heel",
    account: "NT SERVICE\\heel",
    system32: roots.system32,
  };
}

/** A program in System32, by absolute path. */
export function sys32(layout: Pick<WindowsLayout, "system32">, exe: string): string {
  return `${layout.system32}\\${exe}`;
}

export const nodeExe = (layout: WindowsLayout): string => `${layout.programs}\\node.exe`;
export const npmCli = (layout: WindowsLayout): string =>
  `${layout.programs}\\node_modules\\npm\\bin\\npm-cli.js`;
export const heelJs = (layout: WindowsLayout): string =>
  `${layout.programs}\\node_modules\\useheel\\bin\\heel.js`;
export const heelPackageJson = (layout: WindowsLayout): string =>
  `${layout.programs}\\node_modules\\useheel\\package.json`;
/** WinSW reads the XML beside it with the same name. */
export const winswExe = (layout: WindowsLayout): string => `${layout.programs}\\heel-service.exe`;
export const winswXml = (layout: WindowsLayout): string => `${layout.programs}\\heel-service.xml`;
export const npmrc = (layout: WindowsLayout): string => `${layout.programs}\\etc\\npmrc`;
/** npm won't load one file as both its user and global config, so the user one is apart. */
export const npmUserrc = (layout: WindowsLayout): string => `${layout.programs}\\etc\\npmrc-user`;

/** The folder heel install puts on the machine's PATH, holding only heel.cmd. */
export const binDir = (layout: WindowsLayout): string => `${layout.programs}\\bin`;
export const heelCmd = (layout: WindowsLayout): string => `${binDir(layout)}\\heel.cmd`;

/** Pure: the `heel` on the PATH, which runs the install's own Node and heel by absolute path. */
export function launcherCmd(layout: WindowsLayout): string {
  return `@"${nodeExe(layout)}" "${heelJs(layout)}" %*\r\n`;
}

/** Where heel install builds a new Program Files folder before swapping it in. */
export function stagingOf(path: string): string {
  return `${path}.incoming`;
}

function xml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Pure: WinSW's service definition. The account is set with sc.exe after WinSW makes the service. */
export function serviceXml(layout: WindowsLayout): string {
  return `<service>
  <id>${layout.service}</id>
  <name>heel</name>
  <description>heel, the permission gateway for AI agents</description>
  <executable>${xml(nodeExe(layout))}</executable>
  <arguments>"${xml(heelJs(layout))}" serve</arguments>
  <env name="HEEL_HOME" value="${xml(layout.data)}"/>
  <workingdirectory>${xml(layout.data)}</workingdirectory>
  <logpath>${xml(`${layout.data}\\logs`)}</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>5</keepFiles>
  </log>
  <startmode>Automatic</startmode>
  <onfailure action="restart" delay="5 sec"/>
</service>
`;
}

/** The environment every program heel install runs gets: System32 and the install, nothing of the caller's. */
export function childEnv(layout: WindowsLayout): Record<string, string> {
  const windows = layout.system32.slice(0, layout.system32.lastIndexOf("\\"));
  return {
    SystemRoot: windows,
    windir: windows,
    PATH: `${layout.programs};${layout.system32}`,
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
  };
}
