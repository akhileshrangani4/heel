import { HEEL_VERSION } from "../../version.ts";
import {
  type AgentChange,
  finishAgent,
  heldTokenHash,
  isAgentChange,
  ownSettings,
  parseHandoff,
} from "../agent-handoff.ts";
import { checkAgentFlags, parseAgent } from "../commands/agent.ts";
import { elsewhereHome } from "../commands/home.ts";
import { type CliIo, EXIT, RefusedError, stderrPaint, UsageError } from "../common.ts";
import { isLauncher, otherHeel } from "../install/launcher.ts";
import type { Layout } from "../install/layout.ts";
import { done, nextHint, paint, warn } from "../style.ts";
import { newer } from "../update.ts";
import {
  type Binaries,
  closedToOthers,
  type Host,
  installedVersion,
  trustedBinaries,
} from "./host.ts";
import { route } from "./route.ts";
import { absolutePaths, asHeelUser, type Command, serviceAction } from "./sudo.ts";
import { TOUCH_ID_LINE, touchIdOff } from "./touch-id.ts";

/**
 * One `heel` for both sides. Where `sudo heel install` set heel up as its
 * own user, an admin command typed by anyone else runs itself again as that
 * user through sudo, so every hint heel prints (`heel status`, `heel user
 * enroll owner`) is right as written. `heel run` and the other agent-side
 * commands never come here (route.ts).
 */

/** Where heel runs, and what runs it, for one command. */
interface Target {
  io: CliIo;
  host: Host;
  layout: Layout;
  binaries: Binaries;
}

async function runOrRefuse(
  t: Target,
  line: Command,
  capture: boolean,
): Promise<{ code: number; stdout: string }> {
  const ran = await t.host.run(line.command, line.args, { capture });
  if (ran.code === 127) {
    throw new RefusedError(`heel runs as ${t.layout.user}, and reaching it needs ${line.command}`);
  }
  return ran;
}

/** `start` and `restart`: launchd or systemd starts heel as heel's user; heel passes them nothing. */
async function service(t: Target, argv: readonly string[]): Promise<number> {
  const { layout } = t;
  const [action, ...rest] = argv;
  if (rest.length > 0) {
    throw new UsageError(
      `heel ${action} takes no flags here: heel runs as ${layout.user}, started as it is`,
    );
  }
  let verb: "start" | "restart" = "start";
  if (action === "restart") verb = "restart";
  const ran = await runOrRefuse(t, serviceAction(layout, verb), false);
  if (ran.code !== 0) return ran.code;
  const p = paint(t.io.color === true);
  const manager = { macos: "launchd", linux: "systemd" }[layout.os];
  t.io.stdout.write(
    `${done(p, `Asked ${manager} to ${verb} heel, as ${layout.user}`)}\n${nextHint(p, ["heel status"]).join("\n")}\n`,
  );
  return EXIT.ok;
}

/**
 * The token handoff is one heel talking to another: both must be the same
 * version. A newer heel brings the install up to itself; an older one is
 * the wrong heel to type, since heel install never moves the install back.
 */
function sameVersion(t: Target): void {
  const installed = installedVersion(t.host, t.layout);
  if (installed === HEEL_VERSION) return;
  let fix = "Bring them together first: sudo heel install";
  if (installed !== null && newer(installed, HEEL_VERSION)) {
    fix = `Run it with ${t.layout.launcher}, the heel sudo heel install put on your PATH`;
  }
  throw new RefusedError(
    `heel in ${t.layout.prefix} is ${installed ?? "a version this heel can't read"}, and this heel is ${HEEL_VERSION}. ${fix}`,
  );
}

/**
 * Which heel this is, once, where the person typed it: an npm heel earlier
 * on the PATH than the launcher would otherwise be the heel they type, and
 * upgrade, from then on. Said only where the launcher is there to type.
 */
function sayWhichHeel(io: CliIo, host: Host, layout: Layout): void {
  const other = otherHeel(host.packageDir, layout);
  if (other === null || !isLauncher(host.stat(layout.launcher), host.readText(layout.launcher))) {
    return;
  }
  io.stderr.write(`${warn(stderrPaint(io), other)}\n`);
}

/**
 * `agent add|rotate|revoke` as heel's user: its side answers in JSON over a
 * pipe, and this process, the person's own, adds heel to their app and
 * writes their Claude Code settings. Null when the person asked for JSON
 * themselves: theirs, as it comes.
 */
async function handOff(t: Target, argv: readonly string[]): Promise<number | null> {
  const { io } = t;
  const { values, positionals } = parseAgent(argv.slice(1));
  const [change, ...rest] = positionals;
  if (!isAgentChange(change) || values.json === true) return null;
  checkAgentFlags(values, change, io);
  sameVersion(t);
  const args = ["agent", change, "--json"];
  if (values.config !== undefined) args.push("--config", values.config);
  if (values.owner !== undefined) args.push("--owner", values.owner);
  if (values.expires !== undefined) args.push("--expires", values.expires);
  const held = heldTokenHash(ownSettings(io));
  if (held !== null) args.push("--held-token-hash", held);
  args.push("--", ...rest);
  const ran = await runOrRefuse(t, asHeelUser(t.layout, t.binaries, args, io.env), true);
  if (ran.code !== 0) return ran.code;
  const read = parseHandoff(change, ran.stdout);
  if (read.ok) {
    io.stdout.write(await finishAgent(io, change, read.handoff, values.client));
    return EXIT.ok;
  }
  // It changed, but in a shape this heel can't read: show it all, token included, so nothing is lost.
  io.stdout.write(ran.stdout);
  io.stderr.write(
    `${warn(stderrPaint(io), "heel's own user made the change but answered in a shape this heel can't read, so nothing was added to your app. Run sudo heel install, then heel agent rotate with --client.")}\n`,
  );
  return EXIT.failed;
}

/** Each file a command will read, opened by heel's user: refused here, before the password, when it can't. */
function readable(t: Target, paths: readonly string[]): void {
  const { home, user } = t.layout;
  for (const path of paths) {
    if (path === home || path.startsWith(`${home}/`)) continue;
    const closed = closedToOthers(t.host, path);
    if (closed === null) continue;
    throw new RefusedError(
      `heel runs as ${user}, which can't read ${path}: ${closed} is closed to other users. Put the file where other users can read it, or give it read access, then run this again.`,
    );
  }
}

async function asHeel(
  t: Target,
  argv: readonly string[],
  given: readonly string[],
): Promise<number> {
  const cwd = t.io.cwd?.() ?? process.cwd();
  const typed = absolutePaths(given, cwd);
  readable(t, typed.paths);
  if (argv[0] === "agent") {
    const handed = await handOff(t, absolutePaths(argv, cwd).args);
    if (handed !== null) return handed;
  }
  const line = asHeelUser(t.layout, t.binaries, typed.args, t.io.env);
  return (await runOrRefuse(t, line, false)).code;
}

/**
 * Runs `heel <argv>` where it belongs, when that isn't this process: its
 * exit code, or null to run it here. `given` is argv as typed, `--no-color`
 * and all, for heel's user to read the same way.
 */
export async function escalate(
  argv: readonly string[],
  given: readonly string[],
  io: CliIo,
): Promise<number | null> {
  const host = io.host;
  if (host === undefined) return null;
  const to = route(argv, io.env, host);
  if (to.kind === "here") return null;
  const { layout } = to.system;
  const binaries = trustedBinaries(host, layout);
  if (!binaries.ok) {
    throw new RefusedError(
      `heel runs as ${layout.user}, but ${binaries.message}, so heel won't run it as ${layout.user}: it could be code your agents changed. Repair it: sudo heel install`,
    );
  }
  // Root needs no password; anyone else needs a terminal for sudo to ask on.
  if (host.uid !== 0 && !host.terminal()) {
    if (argv.length === 0) return elsewhereHome(io, to.system, { kind: "no_terminal" });
    throw new RefusedError(
      `heel runs as its own user, ${layout.user}, so this asks for your password, and there's no terminal here to ask on. Run it in your own terminal: heel ${argv.join(" ")}`,
    );
  }
  sayWhichHeel(io, host, layout);
  if (host.uid !== 0 && touchIdOff(host)) {
    const p = stderrPaint(io);
    io.stderr.write(
      `${p.dim(`Tap Touch ID instead of typing your password, once you run: ${TOUCH_ID_LINE}`)}\n`,
    );
  }
  const target = { io, host, layout, binaries };
  if (to.kind === "service") return service(target, argv);
  return asHeel(target, argv, given);
}
