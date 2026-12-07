import { resolve } from "node:path";
import { type Host, type SystemHeel, systemHeel } from "./host.ts";

/**
 * Which side of heel a command works on, which decides who runs it when
 * heel runs as its own user (`sudo heel install`):
 *
 * - `agent`: the agent's side, over HTTP with its token, or nothing of
 *   heel's at all (help). Runs as whoever typed it.
 * - `local`: runs as whoever typed it, by design: `install` needs root,
 *   `update` updates the heel that typed it, and `serve` and heel's own
 *   helpers are the process itself.
 * - `admin`: reads heel's home or its admin socket, so it runs as heel's user.
 * - `service`: starts heel, which launchd or systemd does for heel's user.
 */
export type Side = "agent" | "local" | "admin" | "service";

/** Every command heel dispatches. A command missing here never leaves this process. */
export const SIDES: Readonly<Record<string, Side>> = {
  run: "agent",
  help: "agent",
  "--help": "agent",
  "-h": "agent",
  "--version": "agent",
  install: "local",
  update: "local",
  serve: "local",
  resume: "local",
  unpause: "local",
  "codemode-worker": "local",
  "codemode-host": "local",
  // Windows: the window Windows opens for an admin command it ran elevated.
  elevated: "local",
  init: "admin",
  vault: "admin",
  connect: "admin",
  account: "admin",
  agent: "admin",
  user: "admin",
  rules: "admin",
  audit: "admin",
  approvals: "admin",
  pause: "admin",
  status: "admin",
  harden: "admin",
  tui: "admin",
  logs: "admin",
  stop: "admin",
  start: "service",
  restart: "service",
};

/** Plain `heel` shows heel's state, which is heel's to read. */
const HOME_SIDE: Side = "admin";

export type Route =
  | { kind: "here" }
  | { kind: "admin"; system: SystemHeel }
  | { kind: "service"; system: SystemHeel };

const HERE: Route = { kind: "here" };

function sideOf(command: string | undefined): Side | null {
  if (command === undefined) return HOME_SIDE;
  if (!Object.hasOwn(SIDES, command)) return null;
  return SIDES[command] ?? null;
}

/** `--help` or `-h` among a command's own arguments; for `heel run`, only before `--`. */
export function asksForHelp(rest: readonly string[]): boolean {
  let own = rest;
  if (rest.includes("--")) own = rest.slice(0, rest.indexOf("--"));
  return own.includes("--help") || own.includes("-h");
}

/** The values of `--config` and `--home`, in either form, before any `--`. */
function namedPlaces(rest: readonly string[]): string[] {
  const places: string[] = [];
  for (const [i, arg] of rest.entries()) {
    if (arg === "--") break;
    const flag = /^--(config|home)(?:=(.*))?$/.exec(arg);
    if (flag === null) continue;
    places.push(flag[2] ?? rest[i + 1] ?? "");
  }
  return places;
}

/** Whether a flag names a place outside heel's home: another heel, which runs here. */
function namesAnotherHeel(rest: readonly string[], home: string): boolean {
  return namedPlaces(rest).some((place) => place !== home && !place.startsWith(`${home}/`));
}

/**
 * Pure: whether `heel <argv>` runs in this process, as heel's user, or
 * through launchd or systemd. Only a heel `sudo heel install` set up is
 * reached that way, and only from outside it: heel's own user, a container
 * and another home or config named, by environment or flag, all run here.
 */
export function route(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  host: Pick<Host, "platform" | "stat" | "uid">,
): Route {
  const [command, ...rest] = argv;
  const side = sideOf(command);
  if (side !== "admin" && side !== "service") return HERE;
  if (asksForHelp(rest)) return HERE;
  if (env["HEEL_CONTAINER"] === "1") return HERE;
  if (env["HEEL_CONFIG"] !== undefined && env["HEEL_CONFIG"] !== "") return HERE;
  const system = systemHeel(host);
  if (system === null) return HERE;
  const home = env["HEEL_HOME"];
  if (home !== undefined && home !== "" && resolve(home) !== system.layout.home) return HERE;
  if (namesAnotherHeel(rest, system.layout.home)) return HERE;
  if (system.homeUid === host.uid) return HERE;
  return { kind: side, system };
}
