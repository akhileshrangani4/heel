import type { AdminResults } from "../admin/protocol.ts";
import { type Paint, pad } from "./style.ts";

/**
 * `heel` on its own: where heel stands, in a line or two, and the two or
 * three commands that make sense next (clig.dev: suggest what to run).
 * Everything else is one `heel help` away.
 */

export type HomeState =
  | { kind: "not_set_up" }
  | { kind: "stopped"; url: string }
  | {
      kind: "running";
      version: string;
      url: string;
      passkeys: number;
      devices: number;
      agents: number;
      accounts: number;
      signedOut: number;
      waiting: number;
      toDecide: number;
      paused: boolean;
    };

type Running = Extract<HomeState, { kind: "running" }>;
type Step = { run: string; why: string };

function plural(n: number, one: string): string {
  if (n === 1) return `${n} ${one}`;
  return `${n} ${one}s`;
}

/** Pure: what's next, most urgent first, at most three. */
export function nextSteps(state: HomeState): Step[] {
  if (state.kind === "not_set_up") {
    return [{ run: "heel init", why: "set heel up, about a minute" }];
  }
  if (state.kind === "stopped") {
    return [
      { run: "heel start", why: "run it in the background" },
      { run: "heel logs", why: "see why it stopped" },
    ];
  }
  const steps: Step[] = [];
  if (state.passkeys === 0)
    steps.push({ run: "heel user enroll owner", why: "get a passkey to approve with" });
  if (state.waiting + state.toDecide > 0)
    steps.push({ run: "heel tui", why: "see what's waiting" });
  if (state.agents === 0) {
    steps.push({
      run: "heel agent add claude-code --client claude-code",
      why: "give an agent a token",
    });
  }
  if (state.accounts === 0)
    steps.push({ run: "heel connect github --as github", why: "connect your first account" });
  if (state.signedOut > 0)
    steps.push({ run: "heel status", why: "see which accounts need sign-in" });
  if (state.devices === 0 && state.passkeys > 0) {
    steps.push({ run: `open ${state.url}/settings`, why: "turn on phone notifications" });
  }
  if (steps.length === 0)
    steps.push(
      { run: "heel tui", why: "watch calls live" },
      { run: "heel status", why: "the full picture" },
    );
  return steps.slice(0, 3);
}

/** Pure: one line in heel's voice about what needs you. */
function mood(state: Running, p: Paint): string {
  if (state.paused) return p.amber("Paused. Agents' calls wait until you resume.");
  const needs = state.waiting + state.toDecide;
  if (needs > 0) return p.amber(`${plural(needs, "thing")} waiting for you.`);
  if (state.agents === 0 || state.accounts === 0) return "Almost there. A couple of steps left.";
  return p.green("All quiet. Nothing needs you.");
}

function header(state: HomeState, p: Paint): string[] {
  const mark = p.badge(" heel ");
  if (state.kind === "not_set_up") return [`${mark}  ${p.dim("not set up yet")}`];
  if (state.kind === "stopped") return [`${mark}  ${p.red("●")} stopped  ${p.dim(state.url)}`];
  return [`${mark}  ${p.dim(`v${state.version}`)}  ${p.green("●")} running  ${p.cyan(state.url)}`];
}

function summary(state: HomeState, p: Paint): string[] {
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
  const width = Math.max(...steps.map((s) => s.run.length)) + 4;
  const lines = [
    "",
    ...header(state, p).map((l) => `  ${l}`),
    ...summary(state, p),
    "",
    `  ${p.bold("Next")}`,
    ...steps.map((s) => `    ${pad(p.bold(s.run), width)}${p.dim(s.why)}`),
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
    signedOut: lists.accounts.filter((a) => a.status !== "active").length,
    waiting: lists.approvals.filter((a) => a.status === "pending").length,
    toDecide: lists.proposals.length,
    paused: lists.pauses.some((x) => x.scope === "global"),
  };
}
