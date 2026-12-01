import type { CliIo } from "../../src/cli/common.ts";
import type { InstallSystem } from "../../src/cli/install/system.ts";
import { main } from "../../src/cli/main.ts";

/** `heel install` against a fake machine, as sudo run by avi. */
export async function install(
  argv: string[],
  system: InstallSystem | undefined,
  env: Record<string, string> = { SUDO_USER: "avi" },
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    env,
    stdin: (async function* () {})(),
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
  };
  if (system !== undefined) io.install = system;
  const code = await main(["install", ...argv], io);
  return { code, stdout, stderr };
}

/** The ids of a plan's steps, in order. */
export function ids(plan: { ok: boolean; steps?: { id: string }[] }): string[] {
  return (plan.steps ?? []).map((step) => step.id);
}
