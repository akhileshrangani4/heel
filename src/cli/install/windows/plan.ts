import type { Failure } from "../../../util/result.ts";
import { type WinRun, type WinStep, winRun } from "./actions.ts";
import {
  binDir,
  heelCmd,
  launcherCmd,
  npmrc,
  npmUserrc,
  serviceXml,
  stagingOf,
  sys32,
  WINSW,
  type WindowsLayout,
  winswExe,
  winswXml,
} from "./layout.ts";
import { type DataMode, dataMode, dataSteps, heelRun } from "./plan-data.ts";
import { pathSteps } from "./plan-path.ts";
import type { WindowsState } from "./probe.ts";

export interface WindowsOptions {
  layout: WindowsLayout;
  /** The heel to install: a version on npm, or a package file `npm pack` made. */
  version: string;
  packageFile: string | null;
  arch: "x64" | "arm64";
}

export interface WindowsPlan {
  ok: true;
  mode: DataMode;
  steps: WinStep[];
  found: string[];
  notes: string[];
  verify: WinRun;
  /** The person's old heel, deleted once the new one answers and they say so. */
  cleanup: string | null;
}

/** Node 26.13 or later, the line heel install downloads. */
export function windowsNodeOk(version: string | null): boolean {
  const match = /^v(\d+)\.(\d+)\./.exec(version ?? "");
  return match !== null && Number(match[1]) === 26 && Number(match[2]) >= 13;
}

function npmInstall(layout: WindowsLayout, dir: string, spec: string): WinRun {
  return winRun(`${dir}\\node.exe`, [
    `${dir}\\node_modules\\npm\\bin\\npm-cli.js`,
    "install",
    "-g",
    "--prefix",
    dir,
    spec,
    // An empty npmrc of the install's own: no one's .npmrc picks the registry or the package.
    "--userconfig",
    npmUserrc({ ...layout, programs: dir }),
    "--globalconfig",
    npmrc({ ...layout, programs: dir }),
    "--registry",
    "https://registry.npmjs.org/",
    "--cache",
    `${dir}\\.npm-cache`,
  ]);
}

function programSteps(state: WindowsState, options: WindowsOptions, found: string[]): WinStep[] {
  const { layout, arch } = options;
  const { programs } = layout;
  const steps: WinStep[] = [];
  const rebuild = !windowsNodeOk(state.node);
  let dir = programs;
  if (rebuild) {
    dir = stagingOf(programs);
    steps.push({
      id: "node",
      title: "Downloaded Node 26 from nodejs.org, checked against its SHA-256",
      actions: [
        { kind: "remove", path: dir },
        { kind: "mkdir", path: `${dir}\\etc` },
        { kind: "write", path: npmrc({ ...layout, programs: dir }), text: "" },
        { kind: "write", path: npmUserrc({ ...layout, programs: dir }), text: "" },
        { kind: "node", arch, dest: dir },
      ],
    });
  } else {
    found.push(`Node ${state.node} in ${programs}`);
  }
  const spec = options.packageFile ?? `useheel@${options.version}`;
  if (rebuild || options.packageFile !== null || state.heelVersion !== options.version) {
    let title = `Installed heel ${options.version} in ${programs}`;
    if (options.packageFile !== null) title = `Installed heel from ${options.packageFile}`;
    else if (state.heelVersion !== null && state.heelVersion !== options.version) {
      title = `Moved heel in ${programs} from ${state.heelVersion} to ${options.version}`;
    }
    steps.push({ id: "heel", title, actions: [npmInstall(layout, dir, spec)] });
  } else {
    found.push(`heel ${options.version} in ${programs}`);
  }
  const pinned = WINSW.assets[arch].sha256;
  if (rebuild || state.winsw !== pinned) {
    steps.push({
      id: "winsw",
      title: `Downloaded WinSW ${WINSW.version}, checked against the SHA-256 heel pins`,
      actions: [{ kind: "winsw", arch, dest: winswExe({ ...layout, programs: dir }) }],
    });
  } else {
    found.push(`WinSW ${WINSW.version}`);
  }
  const xml = serviceXml(layout);
  if (rebuild || state.serviceXml !== xml) {
    steps.push({
      id: "service-file",
      title: `Wrote ${winswXml(layout)}`,
      actions: [{ kind: "write", path: winswXml({ ...layout, programs: dir }), text: xml }],
    });
  }
  const launcher = launcherCmd(layout);
  if (rebuild || state.launcher !== launcher) {
    const at = { ...layout, programs: dir };
    steps.push({
      id: "launcher",
      title: `Wrote ${heelCmd(layout)}, which runs heel in ${programs}`,
      actions: [
        { kind: "mkdir", path: binDir(at) },
        { kind: "write", path: heelCmd(at), text: launcher },
      ],
    });
  }
  if (steps.length === 0) return steps;
  const icacls = sys32(layout, "icacls.exe");
  const own = [winRun(icacls, [dir, "/reset", "/T", "/C", "/Q"])];
  if (rebuild) {
    steps.push({
      id: "own-install",
      title: `Put Node and heel in ${programs}, which only Administrators can change`,
      actions: [...own, { kind: "swap", from: dir, to: programs }],
    });
  } else {
    steps.push({
      id: "own-install",
      title: `Made ${programs} Administrators' to change`,
      actions: own,
    });
  }
  return steps;
}

function serviceSteps(state: WindowsState, layout: WindowsLayout, found: string[]): WinStep[] {
  const sc = sys32(layout, "sc.exe");
  const steps: WinStep[] = [];
  if (!state.service.exists) {
    steps.push({
      id: "service",
      title: "Made heel a Windows service, started at every boot",
      actions: [winRun(winswExe(layout), ["install"])],
    });
  }
  if (state.service.account?.toLowerCase() !== layout.account.toLowerCase()) {
    steps.push({
      id: "account",
      title: `Set the service to run as ${layout.account}, an account of its own`,
      actions: [winRun(sc, ["config", layout.service, "obj=", layout.account])],
    });
  } else {
    found.push(`the heel service, as ${layout.account}`);
  }
  return steps;
}

/** Pure: the whole plan, or why heel install can't go ahead. Nothing has been changed either way. */
export function planWindowsInstall(
  state: WindowsState,
  options: WindowsOptions,
): WindowsPlan | Failure<"not_elevated"> {
  const { layout } = options;
  if (!state.elevated) {
    return {
      ok: false,
      code: "not_elevated",
      message:
        "heel install makes a Windows service and a folder only Administrators can open, so it needs an elevated terminal. Open one with Run as administrator, then run this again.",
    };
  }
  const found: string[] = [];
  const notes: string[] = [];
  const mode = dataMode(state);
  const work = [...programSteps(state, options, found), ...serviceSteps(state, layout, found)];
  const data = dataSteps(state, layout, mode, found, notes);
  const sc = sys32(layout, "sc.exe");
  const steps: WinStep[] = [];
  const changing = work.length > 0 || data.length > 0;
  if (changing && state.service.running) {
    // Node and heel can't be replaced while the service runs them.
    steps.push({
      id: "stop",
      title: "Stopped heel's service while it changes",
      actions: [winRun(sc, ["stop", layout.service], { okCodes: [1062] })],
    });
  }
  steps.push(...work, ...data, ...pathSteps(state, layout, found));
  if (changing || !state.service.running) {
    let title = "Started heel's service";
    if (state.service.running) title = "Restarted heel's service";
    // 1056: already running.
    steps.push({
      id: "start",
      title,
      actions: [winRun(sc, ["start", layout.service], { okCodes: [1056], retries: 5 })],
    });
  } else {
    found.push("heel, running as a service");
  }
  let cleanup: string | null = null;
  if (state.ownerHeel !== null && (mode === "migrate" || mode === "leftover")) {
    cleanup = state.ownerHeel.dir;
  }
  return {
    ok: true,
    mode,
    steps,
    found,
    notes,
    verify: heelRun(layout, layout.data, ["status"]),
    cleanup,
  };
}
