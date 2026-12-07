import { win32 } from "node:path";
import { type CliIo, EXIT, RefusedError, stderrPaint, UsageError } from "../common.ts";
import {
  heelJs,
  nodeExe,
  type WindowsLayout,
  windowsLayout,
  winswXml,
} from "../install/windows/layout.ts";
import { done, nextHint, paint } from "../style.ts";
import type { Host } from "./host.ts";
import { asksForHelp, SIDES } from "./route.ts";
import { changeableByOthers } from "./windows-acl.ts";
import type { WindowsHost } from "./windows-host.ts";

/**
 * One `heel` on Windows (ADR 0014, 0016). Where `heel install` set heel up
 * as a service, its data and admin pipe are open only to Administrators, so
 * an admin command typed in a normal terminal runs again elevated, through
 * Windows' prompt, in a window of its own, as the install's own Node and
 * heel. From an elevated terminal it runs here, with heel's home, and
 * start, stop and restart ask the service.
 */

type Run = (argv: string[], io: CliIo) => Promise<number>;

interface Windows {
  io: CliIo;
  host: Host;
  win: WindowsHost;
  run: Run;
}

function sameDir(a: string, b: string): boolean {
  return win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase();
}

/** The values of `--config` and `--home`, in either form, before any `--`. */
function namesAnotherHeel(rest: readonly string[], data: string): boolean {
  for (const [i, arg] of rest.entries()) {
    if (arg === "--") return false;
    const flag = /^--(config|home)(?:=(.*))?$/.exec(arg);
    if (flag === null) continue;
    const place = win32.resolve(flag[2] ?? rest[i + 1] ?? "").toLowerCase();
    const home = win32.resolve(data).toLowerCase();
    if (place !== home && !place.startsWith(`${home}\\`)) return true;
  }
  return false;
}

/** The heel `heel install` set up here, as anyone can see it: null when there's none. */
async function installed(w: Windows): Promise<WindowsLayout | null> {
  const roots = await w.win.roots();
  if (roots === null) return null;
  const layout = windowsLayout(roots);
  if (w.host.stat(heelJs(layout)) === null || w.host.stat(winswXml(layout)) === null) return null;
  return layout;
}

/** Whether `heel <argv>` is for the installed heel, and from outside it. */
/**
 * Pure: whether `heel <argv>` could be for an installed heel at all. Read
 * before anything else, since heel's own helpers (code mode's, under Node's
 * permission model) may start no programs.
 */
function adminSide(argv: readonly string[]): boolean {
  const [command, ...rest] = argv;
  let side: string | undefined = "admin";
  if (command !== undefined) side = SIDES[command];
  if (side !== "admin" && side !== "service") return false;
  return !asksForHelp(rest);
}

function forInstalled(argv: readonly string[], io: CliIo, layout: WindowsLayout): boolean {
  const rest = argv.slice(1);
  if (!adminSide(argv)) return false;
  const config = io.env["HEEL_CONFIG"];
  if (config !== undefined && config !== "") return false;
  const home = io.env["HEEL_HOME"];
  if (home !== undefined && home !== "" && !sameDir(home, layout.data)) return false;
  return !namesAnotherHeel(rest, layout.data);
}

/** start, stop and restart ask the service; everything else runs here, with heel's home. */
async function runHere(w: Windows, argv: string[], layout: WindowsLayout): Promise<number> {
  const io = { ...w.io, env: { ...w.io.env, HEEL_HOME: layout.data } };
  const [command, ...rest] = argv;
  if (command !== "start" && command !== "stop" && command !== "restart") {
    return w.run(argv, io);
  }
  if (rest.length > 0) {
    throw new UsageError(`heel ${command} takes no flags here: heel runs as ${layout.account}`);
  }
  const steps: ("start" | "stop")[] = [];
  if (command !== "start") steps.push("stop");
  if (command !== "stop") steps.push("start");
  for (const step of steps) {
    const ran = await w.win.service(step);
    // 1062: wasn't running; 1056: already running.
    if (ran.code !== 0 && ran.code !== 1062 && ran.code !== 1056) {
      io.stderr.write(ran.output);
      return EXIT.failed;
    }
  }
  const p = paint(io.color === true);
  const verbs = { start: "started", stop: "stopped", restart: "restarted" };
  io.stdout.write(`${done(p, `heel's service ${verbs[command]}, as ${layout.account}`)}\n`);
  if (command !== "stop") io.stdout.write(`${nextHint(p, ["heel status"]).join("\n")}\n`);
  return EXIT.ok;
}

/** The install's Node and heel, once only Administrators can change them or the folders they're in. */
async function trusted(w: Windows, layout: WindowsLayout): Promise<void> {
  const pkg = `${layout.programs}\\node_modules\\useheel`;
  const paths = [layout.programs, nodeExe(layout), `${layout.programs}\\node_modules`, pkg];
  paths.push(`${pkg}\\bin`, heelJs(layout));
  const sddls = await w.win.sddl(paths);
  for (const [i, path] of paths.entries()) {
    let who = "an access list heel couldn't read";
    const sddl = sddls[i];
    if (sddl !== null && sddl !== undefined) who = changeableByOthers(sddl) ?? "";
    if (who === "") continue;
    throw new RefusedError(
      `${path} can be changed by ${who}, not only Administrators, so heel won't run it as an administrator: it could be code your agents changed. Repair it: heel install`,
    );
  }
}

/** Runs `file heel.js elevated -- <argv>` through Windows' prompt. */
async function elevate(w: Windows, file: string, heel: string, argv: string[]): Promise<number> {
  const { io, host, win } = w;
  if (!host.terminal()) {
    throw new RefusedError(
      `heel's files are open only to Administrators, so this asks Windows to run it as one, and there's no terminal here to ask from. Run it in your own terminal: heel ${argv.join(" ")}`,
    );
  }
  io.stderr.write(
    `${stderrPaint(io).dim("Windows asks to run this as an administrator; it runs in a window of its own.")}\n`,
  );
  const cwd = io.cwd?.() ?? process.cwd();
  const code = await win.elevate(file, [heel, "elevated", "--", ...argv], cwd);
  if (code === null)
    throw new RefusedError("Windows didn't run it as an administrator, so nothing ran.");
  return code;
}

/** `heel elevated -- <argv>`: the window Windows opened, which stays until Enter is pressed. */
async function elevatedWindow(w: Windows, rest: string[]): Promise<number> {
  if (rest[0] !== "--") throw new UsageError("heel elevated runs only as heel starts it");
  if (!w.win.elevated()) throw new RefusedError("heel elevated runs only as an administrator");
  const argv = rest.slice(1);
  let code: number = EXIT.failed;
  try {
    const layout = await installed(w);
    if (layout !== null && forInstalled(argv, w.io, layout)) code = await runHere(w, argv, layout);
    else code = await w.run(argv, w.io);
  } catch (error) {
    // The window's own boundary: say what went wrong before it closes.
    let message = String(error);
    if (error instanceof Error) message = error.message;
    w.io.stderr.write(`heel: ${message}\n`);
  }
  w.io.stdout.write("\nPress Enter to close this window.\n");
  await w.win.pause();
  return code;
}

/**
 * Runs `heel <argv>` where it belongs on Windows: its exit code, or null to
 * run it here as it is. `run` is heel's own dispatch.
 */
export async function onWindows(argv: string[], io: CliIo, run: Run): Promise<number | null> {
  const host = io.host;
  const win = host?.windows;
  if (host === undefined || win === undefined || host.platform !== "win32") return null;
  const w = { io, host, win, run };
  const [command, ...rest] = argv;
  if (command === "elevated") return elevatedWindow(w, rest);
  if (command === "install") {
    if (win.elevated() || asksForHelp(rest)) return null;
    return elevate(w, process.execPath, `${host.packageDir}\\bin\\heel.js`, argv);
  }
  if (!adminSide(argv)) return null;
  const layout = await installed(w);
  if (layout === null || !forInstalled(argv, io, layout)) return null;
  if (win.elevated()) return runHere(w, argv, layout);
  await trusted(w, layout);
  return elevate(w, nodeExe(layout), heelJs(layout), argv);
}
