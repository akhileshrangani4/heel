import { relative } from "node:path";
import type { PublicAddresses } from "./approve-from.ts";
import type { InitStep } from "./init.ts";
import { type Paint, pad, warn } from "./style.ts";

/**
 * What `heel init` prints: the heel mark, each step as one line, the
 * addresses guided setup gave heel, and the exact commands to run next.
 * Same look as `heel` on its own (home.ts).
 */

type Step = { label: string; run: string; hint?: string };

/** What heel init settled, for its closing screen. */
export interface SummaryInput {
  /** Every command finds this home without an export: it's HEEL_HOME already, or the default. */
  homeFromEnv: boolean;
  /** The HTTPS addresses guided setup gave heel; null when it stays on this computer. */
  addresses: PublicAddresses | null;
  /** The approval address this run moved heel to, when that leaves a passkey made at another address unusable; else null. */
  moved: string | null;
  /** Approvals go through a Cloudflare tunnel, so the page is on the internet: point at Cloudflare Access. */
  cloudflare: boolean;
  /** This run changed the addresses or tunnel of a heel that was set up already: heel reads them only when it starts. */
  restart: boolean;
  /** ` --as-me` when heel would run as the person who typed this (as-me.ts), else "". */
  asMe: string;
}

const LOCAL_AGENT: Step = {
  label: "Add Claude Code",
  run: "heel agent add claude-code --client claude-code",
};

function header(p: Paint): string[] {
  return ["", `  ${p.badge(" heel ")}  ${p.dim("access control for your ai agents")}`, ""];
}

/** Pure: one line per thing heel init made or found, paths shown from heel's home. */
function stepLines(home: string, steps: readonly InitStep[], p: Paint): string[] {
  const shown = steps
    .filter((s) => s.what !== home)
    .map((s) => ({ ...s, name: relative(home, s.what) || s.what }));
  const width = Math.max(0, ...shown.map((s) => s.name.length)) + 2;
  return [
    `  ${p.bold("Set up")}  ${p.dim(home)}`,
    ...shown.map((s) => {
      if (s.done === "kept") return `    ${p.dim("✓")} ${pad(s.name, width)}${p.dim("kept")}`;
      return `    ${p.green("✓")} ${pad(s.name, width)}${p.dim(note(s.name, s.done))}`;
    }),
  ];
}

function note(name: string, done: InitStep["done"]): string {
  if (done === "updated") return "updated";
  if (name.endsWith("owner.yaml")) return "created: reads run, the rest asks you";
  return "created";
}

/** Pure: the steps heel init did, and the one it stopped at, for when it stops partway. */
export function initSteps(
  home: string,
  steps: readonly InitStep[],
  failed: string,
  p: Paint,
): string {
  const lines = [
    ...header(p),
    ...stepLines(home, steps, p),
    `    ${p.red("✗")} ${p.bold(failed)}`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/** Pure: the commands to run next, in order. */
function nextSteps(home: string, input: SummaryInput): Step[] {
  const steps: Step[] = [];
  if (!input.homeFromEnv) {
    steps.push({ label: "Add to your profile", run: `export HEEL_HOME=${home}` });
  }
  steps.push(startStep(input.restart, input.asMe), ...agentSteps(input.addresses));
  if (input.cloudflare && input.addresses !== null) {
    steps.push({
      label: "Add Cloudflare Access",
      run: "heel harden --email <you>",
      hint: `optional, so only you can open ${new URL(input.addresses.approvals).host} (useheel.dev/docs/approvals#cloudflare-access)`,
    });
  }
  steps.push({ label: "Connect GitHub", run: "heel connect github --as github" });
  return steps;
}

function startStep(restart: boolean, asMe: string): Step {
  if (!restart) return { label: "Start heel", run: `heel start${asMe}` };
  return {
    label: "Restart heel",
    run: `heel restart${asMe}`,
    hint: "it reads its addresses and tunnel only when it starts",
  };
}

/** Pure: a passkey, then the first agent: on this computer, or over the agent plane's address. */
function agentSteps(addresses: PublicAddresses | null): Step[] {
  if (addresses === null) {
    return [{ label: "Get a passkey", run: "heel user enroll owner" }, LOCAL_AGENT];
  }
  const passkey = {
    label: "Get a passkey",
    run: "heel user enroll owner",
    hint: "open its link on your phone",
  };
  if (addresses.agents === null) return [passkey, LOCAL_AGENT];
  const mcp = `${addresses.agents}/mcp`;
  return [
    passkey,
    {
      label: "Add Claude Code",
      run: `claude mcp add --transport http --scope user heel ${mcp}`,
      hint: "then /mcp, heel, Authenticate",
    },
    { label: "Add Codex", run: `codex mcp add heel --url ${mcp}` },
  ];
}

/** Pure: where agents connect, as the Addresses block shows it. */
function agentsLine(agents: string | null, p: Paint): string {
  if (agents === null) return "on this computer only";
  return p.cyan(`${agents}/mcp`);
}

function nextLines(steps: readonly Step[], p: Paint): string[] {
  const width = Math.max(...steps.map((s) => s.label.length)) + 3;
  const lines = [`  ${p.bold("Next")}`];
  for (const step of steps) {
    lines.push(`    ${pad(p.dim(step.label), width)}${p.bold(step.run)}`);
    if (step.hint !== undefined) lines.push(`    ${" ".repeat(width)}${p.dim(step.hint)}`);
  }
  return lines;
}

/** Pure: the line under the mark, when there is one. */
function headline(steps: readonly InitStep[], moved: string | null, p: Paint): string[] {
  if (moved !== null) {
    const enroll = p.bold("heel user enroll owner");
    return [
      `  ${warn(p, `Moved to ${moved}. Old passkeys stop working: enroll with ${enroll}.`)}`,
      "",
    ];
  }
  if (steps.length === 0 || steps.some((s) => s.done !== "kept")) return [];
  return [`  ${p.green("Already set up.")} Nothing changed.`, ""];
}

/** Pure: what `heel init` prints when it's done. */
export function initSummary(
  home: string,
  steps: readonly InitStep[],
  input: SummaryInput,
  p: Paint,
): string {
  const { addresses } = input;
  const lines = [
    ...header(p),
    ...headline(steps, input.moved, p),
    ...stepLines(home, steps, p),
    "",
  ];
  if (steps.some((s) => s.what.endsWith("master.key") && s.done === "created")) {
    lines.push(
      `  ${p.amber("!")} Back up master.key off this machine. Without it, stored credentials can't be read.`,
      "",
    );
  }
  if (addresses !== null) {
    lines.push(
      `  ${p.bold("Addresses")}`,
      `    ${p.dim("Approve")}  ${p.cyan(addresses.approvals)}`,
      `    ${p.dim("Agents ")}  ${agentsLine(addresses.agents, p)}`,
      "",
    );
  }
  lines.push(
    ...nextLines(nextSteps(home, input), p),
    "",
    `  heel tui  ${p.dim("·")}  useheel.dev/docs`,
    "",
  );
  return `${lines.join("\n")}\n`;
}
