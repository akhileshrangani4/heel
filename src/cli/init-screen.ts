import { relative } from "node:path";
import type { InitStep } from "./init.ts";
import { type Paint, pad, warn } from "./style.ts";

/**
 * What `heel init` prints: the heel mark, each step as one line, the
 * addresses guided setup gave heel, and the exact commands to run next.
 * Same look as `heel` on its own (home.ts).
 */

type Addresses = { approvals: string; agents: string };
type Step = { label: string; run: string; hint?: string };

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
function nextSteps(home: string, homeFromEnv: boolean, addresses: Addresses | null): Step[] {
  const steps: Step[] = [];
  if (!homeFromEnv) {
    steps.push({ label: "Add to your profile", run: `export HEEL_HOME=${home}` });
  }
  steps.push({ label: "Start heel", run: "heel start" });
  if (addresses === null) {
    steps.push(
      { label: "Get a passkey", run: "heel user enroll owner" },
      { label: "Add Claude Code", run: "heel agent add claude-code --client claude-code" },
    );
  } else {
    const mcp = `${addresses.agents}/mcp`;
    steps.push(
      {
        label: "Get a passkey",
        run: "heel user enroll owner",
        hint: "open its link on your phone",
      },
      {
        label: "Add Claude Code",
        run: `claude mcp add --transport http --scope user heel ${mcp}`,
        hint: "then /mcp, heel, Authenticate",
      },
      { label: "Add Codex", run: `codex mcp add heel --url ${mcp}` },
    );
  }
  steps.push({ label: "Connect GitHub", run: "heel connect github --as github" });
  return steps;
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

/**
 * Pure: the line under the mark. A move to a new address says so, since old
 * passkeys stop working; "Nothing changed" only when nothing did.
 */
function mood(steps: readonly InitStep[], moved: string | null, p: Paint): string[] {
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
  /** Every command finds this home without an export: it's HEEL_HOME already, or the default. */
  homeFromEnv: boolean,
  /** The HTTPS addresses guided setup gave heel; null when it stays on this computer. */
  addresses: Addresses | null,
  /** The approval address heel moved to with --new-address, leaving passkeys made elsewhere; else null. */
  moved: string | null,
  p: Paint,
): string {
  const lines = [...header(p), ...mood(steps, moved, p), ...stepLines(home, steps, p), ""];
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
      `    ${p.dim("Agents ")}  ${p.cyan(`${addresses.agents}/mcp`)}`,
      "",
    );
  }
  lines.push(
    ...nextLines(nextSteps(home, homeFromEnv, addresses), p),
    "",
    `  heel tui  ${p.dim("·")}  useheel.dev/docs`,
    "",
  );
  return `${lines.join("\n")}\n`;
}
