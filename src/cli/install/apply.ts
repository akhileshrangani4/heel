import type { Failure } from "../../util/result.ts";
import { done, failed, type Paint, warn } from "../style.ts";
import type { Action, Cleanup, RunAction, VerifyAction } from "./actions.ts";
import { installCloudflared } from "./cloudflared.ts";
import { installNode, rewriteHomePath } from "./node.ts";
import type { InstallPlan } from "./plan.ts";
import type { InstallSystem } from "./system.ts";

type ActionResult = { ok: true; title?: string; unchanged?: boolean } | Failure<string>;

async function runAction(sys: InstallSystem, action: RunAction): Promise<ActionResult> {
  const options = { cwd: action.cwd ?? "/", interactive: action.interactive === true };
  let result = await sys.run(action.command, action.args, options);
  for (let i = 0; i < (action.retries ?? 0) && result.code !== 0; i++) {
    await sys.sleep(1_000);
    result = await sys.run(action.command, action.args, options);
  }
  if (result.code !== 0) {
    const what = [action.command, ...action.args].join(" ");
    return {
      ok: false,
      code: "command_failed",
      message: `${what} failed (exit ${result.code}): ${result.output.trim().slice(0, 400)}`,
    };
  }
  if (action.unchanged !== undefined && result.output.includes(action.unchanged.when)) {
    return { ok: true, title: action.unchanged.say, unchanged: true };
  }
  return { ok: true };
}

async function apply(sys: InstallSystem, action: Action): Promise<ActionResult> {
  switch (action.kind) {
    case "run":
      return runAction(sys, action);
    case "write":
      return sys.writeText(action.path, action.text, action.mode);
    case "node":
      return installNode(sys, action);
    case "cloudflared":
      return installCloudflared(sys, action);
    case "rewrite": {
      const changed: string[] = [];
      for (const file of action.files) {
        const text = sys.readText(file);
        if (text === null) continue;
        const next = rewriteHomePath(text, action.from, action.to);
        if (next === text) continue;
        const written = sys.writeText(file, next, 0o600);
        if (!written.ok) return written;
        changed.push(file.split("/").pop() ?? file);
      }
      if (changed.length === 0) {
        return { ok: true, title: `No paths into ${action.from} to fix`, unchanged: true };
      }
      return { ok: true, title: `Pointed ${changed.join(" and ")} at ${action.to}` };
    }
    case "no-links":
      return noLinks(sys, action);
  }
}

async function noLinks(
  sys: InstallSystem,
  action: Extract<Action, { kind: "no-links" }>,
): Promise<ActionResult> {
  const { dir, sandboxed } = action;
  const skip = ["(", "-path", sandboxed, "-type", "d", ")", "-prune"];
  const listed = await sys.run(action.find, [dir, ...skip, "-o", "-type", "l", "-print"]);
  if (listed.code !== 0) {
    return {
      ok: false,
      code: "command_failed",
      message: `${action.find} ${dir} failed (exit ${listed.code}): ${listed.output.trim().slice(0, 400)}`,
    };
  }
  const links = listed.output
    .split("\n")
    .filter((line) => line.startsWith(`${dir}/`))
    .map((line) => `${action.from}${line.slice(dir.length)}`);
  if (links.length === 0) return { ok: true };
  return {
    ok: false,
    code: "symlink_in_copy",
    message: `heel install doesn't move symlinks, since heel's user would follow them to files your agents can change: ${links.join(", ")}. Replace each with the file it points to, or delete it, then run this again.`,
  };
}

async function verify(sys: InstallSystem, check: VerifyAction): Promise<boolean> {
  for (let i = 0; i < check.tries; i++) {
    const result = await sys.run(check.check.command, check.check.args, { cwd: "/" });
    if (result.code === 0) return true;
    await sys.sleep(1_000);
  }
  return false;
}

export interface Applied {
  ok: true;
  /** How many steps changed something, the old ~/.heel's delete included. */
  changed: number;
  /** Whether the old ~/.heel was deleted; null when there was none to delete. */
  deleted: boolean | null;
}

/** The loud warning for an old ~/.heel left in place. */
export function leftoverWarning(p: Paint, path: string, rm: string): string[] {
  return [
    warn(p, p.bold(`${path} is still there.`)),
    `  ${p.amber("Your agents can read its master.key and decrypt every account heel holds.")}`,
    `  Delete it once you're sure the new heel works:  sudo ${rm} -rf ${path}`,
  ];
}

interface ApplyOptions {
  yes: boolean;
  /** Asks a yes or no question in a terminal (`CliIo.askYes`); undefined without one. */
  askYes: ((question: string) => Promise<boolean>) | undefined;
  user: string;
  logFile: string;
  /** Says only what went wrong, or changed beyond a routine step, for a heel that was already installed (rerunScreen). */
  quiet?: boolean;
  out: (line: string) => void;
  p: Paint;
}

async function removeOld(
  sys: InstallSystem,
  cleanup: Cleanup,
  { yes, askYes, out, p }: ApplyOptions,
): Promise<boolean> {
  if (!/^\/.+\/\.heel$/.test(cleanup.path)) return false;
  let go = yes;
  if (!go && askYes !== undefined) {
    go = await askYes(
      `Delete ${cleanup.path} now? heel runs from its copy, and agents can read this one's master key.`,
    );
  }
  if (!go) return false;
  const result = await sys.run(cleanup.rm, ["-rf", "--", cleanup.path]);
  if (result.code !== 0 || sys.stat(cleanup.path) !== null) {
    out(failed(p, `Couldn't delete ${cleanup.path}: ${result.output.trim().slice(0, 300)}`));
    return false;
  }
  out(done(p, `Deleted ${cleanup.path} (rm, not the Trash)`));
  return true;
}

/**
 * Carries out a plan, one step at a time, saying what each did as it goes.
 * The first step that fails stops everything after it. The old ~/.heel is
 * deleted only once the new heel answers, and only when the owner says so.
 */
export async function applyPlan(
  plan: InstallPlan,
  sys: InstallSystem,
  options: ApplyOptions,
): Promise<Applied | Failure<"step_failed" | "not_answering">> {
  const { p } = options;
  const say = options.out;
  const out = (line: string) => {
    if (options.quiet !== true) say(line);
  };
  for (const found of plan.found) out(`${p.dim("·")} ${found} ${p.dim("(already there)")}`);
  let changed = 0;
  for (const step of plan.steps) {
    let title: string | undefined;
    let unchanged = false;
    if (step.intro !== undefined) out(`${p.cyan("→")} ${step.intro}`);
    for (const action of step.actions) {
      const result = await apply(sys, action);
      if (!result.ok) {
        say(failed(p, step.title));
        return { ok: false, code: "step_failed", message: result.message };
      }
      title = result.title ?? title;
      unchanged = unchanged || result.unchanged === true;
    }
    if (!unchanged) changed++;
    const shown = !unchanged && step.routine !== true;
    if (shown || options.quiet !== true) say(done(p, title ?? step.title));
  }
  for (const note of plan.notes) say(warn(p, note));
  if (!(await verify(sys, plan.verify))) {
    say(failed(p, `heel isn't answering as ${options.user}`));
    return {
      ok: false,
      code: "not_answering",
      message: `heel didn't answer as ${options.user}. Its log is ${options.logFile}. Nothing old was deleted.`,
    };
  }
  out(done(p, `heel answers, as ${options.user}`));
  if (plan.cleanup === null) return { ok: true, changed, deleted: null };
  const deleted = await removeOld(sys, plan.cleanup, options);
  if (!deleted) {
    for (const line of leftoverWarning(p, plan.cleanup.path, plan.cleanup.rm)) out(line);
    return { ok: true, changed, deleted };
  }
  return { ok: true, changed: changed + 1, deleted };
}
