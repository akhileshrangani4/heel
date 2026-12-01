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
import { type CliIo, EXIT, RefusedError, UsageError } from "../common.ts";
import type { Layout } from "../install/layout.ts";
import { done, nextHint, paint } from "../style.ts";
import { type Host, untrustedPath } from "./host.ts";
import { route } from "./route.ts";
import { absolutePaths, asHeelUser, type Command, serviceAction } from "./sudo.ts";

/**
 * One `heel` for both sides. Where `sudo heel install` set heel up as its
 * own user, an admin command typed by anyone else runs itself again as that
 * user through sudo, so every hint heel prints (`heel status`, `heel user
 * enroll owner`) is right as written. `heel run` and the other agent-side
 * commands never come here (route.ts).
 */

async function runOrRefuse(
  host: Host,
  layout: Layout,
  line: Command,
  capture: boolean,
): Promise<{ code: number; stdout: string }> {
  const ran = await host.run(line.command, line.args, { capture });
  if (ran.code === 127) {
    throw new RefusedError(`heel runs as ${layout.user}, and reaching it needs ${line.command}`);
  }
  return ran;
}

/** `start` and `restart`: launchd or systemd starts heel as heel's user; heel passes them nothing. */
async function service(
  io: CliIo,
  host: Host,
  layout: Layout,
  argv: readonly string[],
): Promise<number> {
  const [action, ...rest] = argv;
  if (rest.length > 0) {
    throw new UsageError(
      `heel ${action} takes no flags here: heel runs as ${layout.user}, started as it is`,
    );
  }
  let verb: "start" | "restart" = "start";
  if (action === "restart") verb = "restart";
  const ran = await runOrRefuse(host, layout, serviceAction(layout, verb), false);
  if (ran.code !== 0) return ran.code;
  const p = paint(io.color === true);
  const manager = { macos: "launchd", linux: "systemd" }[layout.os];
  io.stdout.write(
    `${done(p, `Asked ${manager} to ${verb} heel, as ${layout.user}`)}\n${nextHint(p, ["heel status"]).join("\n")}\n`,
  );
  return EXIT.ok;
}

/**
 * `agent add|rotate|revoke` as heel's user: its side answers in JSON over a
 * pipe, and this process, the person's own, adds heel to their app and
 * writes their Claude Code settings. Null when the person asked for JSON
 * themselves: theirs, as it comes.
 */
async function handOff(
  io: CliIo,
  host: Host,
  layout: Layout,
  argv: readonly string[],
): Promise<number | null> {
  const { values, positionals } = parseAgent(argv.slice(1));
  const [change, ...rest] = positionals;
  if (!isAgentChange(change) || values.json === true) return null;
  checkAgentFlags(values, change, io);
  const args = ["agent", change, ...rest, "--json"];
  if (values.config !== undefined) args.push("--config", values.config);
  if (values.owner !== undefined) args.push("--owner", values.owner);
  if (values.expires !== undefined) args.push("--expires", values.expires);
  const held = heldTokenHash(ownSettings(io));
  if (held !== null) args.push("--held-token-hash", held);
  const ran = await runOrRefuse(host, layout, asHeelUser(layout, args, io.env), true);
  if (ran.code !== 0) return ran.code;
  return finish(io, change, ran.stdout, values.client);
}

async function finish(
  io: CliIo,
  change: AgentChange,
  stdout: string,
  client: string | undefined,
): Promise<number> {
  const read = parseHandoff(change, stdout);
  if (!read.ok) {
    throw new RefusedError(
      `heel's own user answered in a way this heel can't read. Bring them to the same version, ${HEEL_VERSION}: sudo heel install`,
    );
  }
  io.stdout.write(await finishAgent(io, change, read.handoff, client));
  return EXIT.ok;
}

async function asHeel(
  io: CliIo,
  host: Host,
  layout: Layout,
  argv: readonly string[],
  given: readonly string[],
): Promise<number> {
  const cwd = io.cwd?.() ?? process.cwd();
  if (argv[0] === "agent") {
    const handed = await handOff(io, host, layout, absolutePaths(argv, cwd));
    if (handed !== null) return handed;
  }
  const line = asHeelUser(layout, absolutePaths(given, cwd), io.env);
  return (await runOrRefuse(host, layout, line, false)).code;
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
  const untrusted = untrustedPath(host, layout);
  if (untrusted !== null) {
    throw new RefusedError(
      `heel runs as ${layout.user}, but ${untrusted} isn't root's alone, so running heel as ${layout.user} could run code your agents changed. Repair it: sudo heel install`,
    );
  }
  // Root needs no password; anyone else needs a terminal for sudo to ask on.
  if (host.uid !== 0 && !host.terminal()) {
    if (argv.length === 0) return elsewhereHome(io, to.system, { kind: "no_terminal" });
    throw new RefusedError(
      `heel runs as its own user, ${layout.user}, so this asks for your password, and there's no terminal here to ask on. Run it in your own terminal: heel ${argv.join(" ")}`,
    );
  }
  if (to.kind === "service") return service(io, host, layout, argv);
  return asHeel(io, host, layout, argv, given);
}
