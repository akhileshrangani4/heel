import type { CliIo } from "../../src/cli/common.ts";
import type { InstallSystem } from "../../src/cli/install/system.ts";
import { main } from "../../src/cli/main.ts";

/**
 * `heel install` against a fake machine, as sudo run by avi. `askYes`
 * answers its questions, as a terminal would; without one there's none.
 */
export async function install(
  argv: string[],
  system: InstallSystem | undefined,
  askYes?: (question: string) => Promise<boolean>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    env: { SUDO_USER: "avi" },
    stdin: (async function* () {})(),
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
  };
  if (system !== undefined) io.install = system;
  if (askYes !== undefined) io.askYes = askYes;
  const code = await main(["install", ...argv], io);
  return { code, stdout, stderr };
}

/** Says yes to everything but deleting the old ~/.heel. */
export const keepOldCopy = async (question: string) => !question.includes("Delete");

/** The ids of a plan's steps, in order. */
export function ids(plan: { ok: boolean; steps?: { id: string }[] }): string[] {
  return (plan.steps ?? []).map((step) => step.id);
}
