import type { Failure } from "../../../util/result.ts";
import { done, failed, type Paint, warn } from "../../style.ts";
import type { WinAction, WinRun } from "./actions.ts";
import { installWindowsNode, installWinsw } from "./downloads.ts";
import { childEnv, type WindowsLayout } from "./layout.ts";
import type { WindowsPlan } from "./plan.ts";
import type { WindowsSystem } from "./system.ts";

type ActionResult = { ok: true; title?: string; unchanged?: boolean } | Failure<string>;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Pure: `text` with every path into `from` pointing into `to` instead, as
 * written plainly or with doubled backslashes (a quoted YAML string). `from`
 * must end there or go on with a separator, so `.heel2` is left alone.
 */
export function rewriteWindowsPath(text: string, from: string, to: string): string {
  const end = `(?=$|[\\\\/"'\\s])`;
  const doubled = (path: string): string => path.replaceAll("\\", "\\\\");
  return text
    .replace(
      new RegExp(`${escapeRegExp(doubled(from))}${end}`, "gim"),
      doubled(to).replaceAll("$", "$$$$"),
    )
    .replace(new RegExp(`${escapeRegExp(from)}${end}`, "gim"), to.replaceAll("$", "$$$$"));
}

async function runAction(
  sys: WindowsSystem,
  layout: WindowsLayout,
  action: WinRun,
): Promise<ActionResult> {
  const env = { ...childEnv(layout), ...action.env };
  const ok = (code: number): boolean => code === 0 || (action.okCodes ?? []).includes(code);
  let result = await sys.run(action.command, action.args, env);
  for (let i = 0; i < (action.retries ?? 0) && !ok(result.code); i++) {
    await sys.sleep(1_000);
    result = await sys.run(action.command, action.args, env);
  }
  if (action.unchanged !== undefined && result.output.includes(action.unchanged.when)) {
    return { ok: true, title: action.unchanged.say, unchanged: true };
  }
  if (!ok(result.code)) {
    const what = [action.command, ...action.args].join(" ");
    return {
      ok: false,
      code: "command_failed",
      message: `${what} failed (exit ${result.code}): ${result.output.trim().slice(0, 400)}`,
    };
  }
  return { ok: true };
}

function rewrite(
  sys: WindowsSystem,
  action: Extract<WinAction, { kind: "rewrite" }>,
): ActionResult {
  const changed: string[] = [];
  for (const file of action.files) {
    const text = sys.readText(file);
    if (text === null) continue;
    const next = rewriteWindowsPath(text, action.from, action.to);
    if (next === text) continue;
    const written = sys.writeText(file, next);
    if (!written.ok) return written;
    changed.push(file.slice(file.lastIndexOf("\\") + 1));
  }
  if (changed.length === 0)
    return { ok: true, title: `No paths into ${action.from} to fix`, unchanged: true };
  return { ok: true, title: `Pointed ${changed.join(" and ")} at ${action.to}` };
}

async function apply(
  sys: WindowsSystem,
  layout: WindowsLayout,
  action: WinAction,
): Promise<ActionResult> {
  switch (action.kind) {
    case "run":
      return runAction(sys, layout, action);
    case "write":
      return sys.writeText(action.path, action.text);
    case "mkdir":
      return sys.makeDir(action.path);
    case "remove":
      return sys.removeTree(action.path);
    case "swap": {
      const removed = sys.removeTree(action.to);
      if (!removed.ok) return removed;
      return sys.rename(action.from, action.to);
    }
    case "node":
      return installWindowsNode(sys, layout, action.arch, action.dest);
    case "winsw":
      return installWinsw(sys, action.arch, action.dest);
    case "copy":
      return sys.copyTree(action.from, action.to, action.last);
    case "rewrite":
      return rewrite(sys, action);
  }
}

export interface WindowsApplyOptions {
  layout: WindowsLayout;
  yes: boolean;
  askYes: ((question: string) => Promise<boolean>) | undefined;
  out: (line: string) => void;
  p: Paint;
}

async function removeOld(
  sys: WindowsSystem,
  path: string,
  options: WindowsApplyOptions,
): Promise<boolean> {
  const { yes, askYes, out, p } = options;
  if (!/^[A-Za-z]:\\.+\\\.heel$/.test(path)) return false;
  let go = yes;
  if (!go && askYes !== undefined) {
    go = await askYes(
      `Delete ${path} now? heel runs from its copy, and agents can read this one's master key.`,
    );
  }
  if (!go) return false;
  const removed = sys.removeTree(path);
  if (!removed.ok || sys.exists(path)) {
    out(failed(p, `Couldn't delete ${path}`));
    return false;
  }
  out(done(p, `Deleted ${path} (not the Recycle Bin)`));
  return true;
}

/**
 * Carries out a plan, one step at a time, saying what each did. The first
 * step that fails stops everything after it. The person's old heel is
 * deleted only once the new one answers, and only when they say so.
 */
export async function applyWindowsPlan(
  plan: WindowsPlan,
  sys: WindowsSystem,
  options: WindowsApplyOptions,
): Promise<{ ok: true; changed: number } | Failure<"step_failed" | "not_answering">> {
  const { out, p, layout } = options;
  for (const found of plan.found) out(`${p.dim("·")} ${found} ${p.dim("(already there)")}`);
  let changed = 0;
  for (const step of plan.steps) {
    let title: string | undefined;
    let unchanged = false;
    for (const action of step.actions) {
      const result = await apply(sys, layout, action);
      if (!result.ok) {
        out(failed(p, step.title));
        return { ok: false, code: "step_failed", message: result.message };
      }
      title = result.title ?? title;
      unchanged = unchanged || result.unchanged === true;
    }
    if (!unchanged) changed++;
    out(done(p, title ?? step.title));
  }
  for (const note of plan.notes) out(warn(p, note));
  let answered = false;
  for (let i = 0; i < 20 && !answered; i++) {
    answered = (await runAction(sys, layout, plan.verify)).ok;
    if (!answered) await sys.sleep(1_000);
  }
  if (!answered) {
    out(failed(p, `heel isn't answering as ${layout.account}`));
    return {
      ok: false,
      code: "not_answering",
      message: `heel didn't answer as ${layout.account}. Its log is in ${layout.data}\\logs. Nothing old was deleted.`,
    };
  }
  out(done(p, `heel answers, as ${layout.account}`));
  if (plan.cleanup !== null) {
    if (await removeOld(sys, plan.cleanup, options)) changed++;
    else {
      out(warn(p, p.bold(`${plan.cleanup} is still there.`)));
      out(
        `  ${p.amber("Your agents can read its master.key and decrypt every account heel holds.")}`,
      );
      out(`  Delete it once you're sure the new heel works.`);
    }
  }
  return { ok: true, changed };
}
