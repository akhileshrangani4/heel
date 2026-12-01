import type { AdminResults } from "../admin/protocol.ts";
import { type AccountNeeds, accountNeeds, accountNeedsText } from "../core/account-needs.ts";
import { type Paint, pad } from "./style.ts";

/**
 * `heel` on its own: where heel stands, in a line or two, and the two or
 * three commands that make sense next (clig.dev: suggest what to run).
 * Everything else is one `heel help` away.
 */

export type HomeState =
  /** `named`: HEEL_HOME names a folder to set up; else heel goes under its own user. */
  | { kind: "not_set_up"; named?: boolean }
  /**
   * heel runs as its own user (`sudo heel install`) and this process can't
   * look inside: no terminal for sudo's password, or HEEL_HOME names a home
   * with no heel in it.
   */
  | { kind: "elsewhere"; user: string; home: string; why: Elsewhere }
  /** `asMe`: a heel of the person's own, which starts only with --as-me. */
  | { kind: "stopped"; url: string; runsAs?: string; asMe?: boolean }
  | {
      kind: "running";
      /** heel's own user, when heel runs as one. */
      runsAs?: string;
      version: string;
      url: string;
      passkeys: number;
      devices: number;
      agents: number;
      accounts: number;
      needs: AccountNeeds;
      waiting: number;
      toDecide: number;
      paused: boolean;
    };

type Running = Extract<HomeState, { kind: "running" }>;

/** Why plain `heel` only says where heel is: no terminal for sudo, or a HEEL_HOME with no heel. */
export type Elsewhere = { kind: "no_terminal" } | { kind: "home_elsewhere"; dir: string };
type Step = { run: string; why: string };

function plural(n: number, one: string): string {
  if (n === 1) return `${n} ${one}`;
  return `${n} ${one}s`;
}

/** Pure: what's next, most urgent first, at most three. */
export function nextSteps(state: HomeState): Step[] {
  if (state.kind === "not_set_up") {
    if (state.named === true) return [{ run: "heel init", why: "Set heel up here" }];
    return [{ run: "sudo heel install", why: "Set heel up as its own user" }];
  }
  if (state.kind === "elsewhere") return [{ run: "heel status", why: "See how it's doing" }];
  if (state.kind === "stopped" && state.asMe === true) {
    return [
      { run: "sudo heel install", why: "Move it to its own user" },
      { run: "heel start --as-me", why: "Or start it as you" },
      { run: "heel logs", why: "See why it stopped" },
    ];
  }
  if (state.kind === "stopped") {
    return [
      { run: "heel start", why: "Start heel" },
      { run: "heel logs", why: "See why it stopped" },
    ];
  }
  const steps: Step[] = [];
  if (state.passkeys === 0) steps.push({ run: "heel user enroll owner", why: "Get a passkey" });
  if (state.waiting + state.toDecide > 0)
    steps.push({ run: "heel tui", why: "See what's waiting" });
  if (state.agents === 0) {
    steps.push({
      run: "heel agent add claude-code --client claude-code",
      why: "Add Claude Code",
    });
  }
  if (state.accounts === 0)
    steps.push({ run: "heel connect github --as github", why: "Connect GitHub" });
  if (state.needs.signIn + state.needs.reconnect > 0) {
    steps.push({ run: "heel status", why: "See which accounts need you" });
  }
  if (state.devices === 0 && state.passkeys > 0) {
    steps.push({ run: `open ${state.url}/settings`, why: "Turn on notifications" });
  }
  if (steps.length === 0)
    steps.push(
      { run: "heel tui", why: "Watch it live" },
      { run: "heel status", why: "Everything" },
    );
  return steps.slice(0, 3);
}

/** Pure: what the person's accounts need, as a sentence; null when nothing. */
function needsMood(needs: AccountNeeds): string | null {
  if (needs.signIn > 0 && needs.reconnect > 0)
    return `Accounts need you: ${accountNeedsText(needs)}.`;
  if (needs.signIn === 1) return "1 account needs sign-in.";
  if (needs.signIn > 1) return `${needs.signIn} accounts need sign-in.`;
  if (needs.reconnect === 1) return "1 account needs reconnecting.";
  if (needs.reconnect > 1) return `${needs.reconnect} accounts need reconnecting.`;
  return null;
}

/** Pure: one line in heel's voice about what needs you. */
function mood(state: Running, p: Paint): string {
  if (state.paused) return p.amber("Paused. Agents' calls wait until you resume.");
  const needs = state.waiting + state.toDecide;
  if (needs > 0) return p.amber(`${plural(needs, "thing")} waiting for you.`);
  const accountsMood = needsMood(state.needs);
  if (accountsMood !== null) return p.amber(accountsMood);
  if (state.agents === 0 || state.accounts === 0) return "Almost there. A couple of steps left.";
  return p.green("All quiet. Nothing needs you.");
}

/** ` as _heel`, after running or stopped, when heel runs as its own user. */
function asUser(state: { runsAs?: string }): string {
  if (state.runsAs === undefined) return "";
  return ` as ${state.runsAs}`;
}

function header(state: HomeState, p: Paint): string[] {
  const mark = p.badge(" heel ");
  if (state.kind === "not_set_up") return [`${mark}  ${p.dim("not set up yet")}`];
  if (state.kind === "elsewhere") {
    return [`${mark}  runs as ${p.bold(state.user)}, from ${p.dim(state.home)}`];
  }
  if (state.kind === "stopped") {
    return [`${mark}  ${p.red("●")} stopped${asUser(state)}  ${p.dim(state.url)}`];
  }
  const running = `${p.green("●")} running${asUser(state)}`;
  return [`${mark}  ${p.dim(`v${state.version}`)}  ${running}  ${p.cyan(state.url)}`];
}

/** Pure: why plain `heel` can't show more, in a line. */
function elsewhereNote(why: Elsewhere): string {
  if (why.kind === "home_elsewhere") {
    return `HEEL_HOME names ${why.dir}, which has no heel. Unset it to reach this one.`;
  }
  return "Its admin commands ask for your password: run them in your own terminal.";
}

function summary(state: HomeState, p: Paint): string[] {
  if (state.kind === "elsewhere") return ["", `  ${p.amber(elsewhereNote(state.why))}`];
  if (state.kind !== "running") return [];
  const counts = [
    plural(state.agents, "agent"),
    plural(state.accounts, "account"),
    `${state.waiting} waiting`,
  ].join(p.dim("  ·  "));
  return ["", `  ${counts}`, `  ${mood(state, p)}`];
}

/** Pure: the whole screen. */
export function renderHome(state: HomeState, p: Paint): string {
  const steps = nextSteps(state);
  const width = Math.max(...steps.map((s) => s.why.length)) + 3;
  const lines = [
    "",
    ...header(state, p).map((l) => `  ${l}`),
    ...summary(state, p),
    "",
    `  ${p.bold("Next")}`,
    ...steps.map((s) => `    ${pad(p.dim(s.why), width)}${p.bold(s.run)}`),
    "",
    `  heel help  ${p.dim("·")}  useheel.dev/docs`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/** Pure: a running heel's state from its admin answers. */
export function runningState(
  url: string,
  ping: Partial<AdminResults["ping"]>,
  lists: {
    agents: AdminResults["agent.list"];
    accounts: AdminResults["account.list"];
    approvals: AdminResults["approvals.list"];
    proposals: AdminResults["proposals.list"];
    pauses: AdminResults["pause.list"];
  },
): HomeState {
  return {
    kind: "running",
    version: ping.version ?? "",
    url,
    passkeys: ping.passkeys ?? 0,
    devices: ping.notifiedDevices ?? 0,
    agents: lists.agents.filter((a) => a.revokedAt === null).length,
    accounts: lists.accounts.length,
    needs: accountNeeds(lists.accounts),
    waiting: lists.approvals.filter((a) => a.status === "pending").length,
    toDecide: lists.proposals.length,
    paused: lists.pauses.some((x) => x.scope === "global"),
  };
}
