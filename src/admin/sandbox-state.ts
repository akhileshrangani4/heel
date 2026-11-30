import type { AdminDeps, Refusal } from "./deps.ts";

/** Where to read how to run heel so the sandbox works. */
const DOCKER_POINTER =
  "Run heel on Linux with bubblewrap, or in Docker: https://useheel.dev/docs/connect#any-cli-with-heel-run";

/** The other way, at its cost (ADR 0011). */
const NO_SANDBOX_POINTER =
  "Or connect it again with --no-sandbox to run it outside the sandbox, where it can read heel's files, including the vault";

/** What `heel status` shows: whether `heel run` and local MCP servers can work on this host. */
export type SandboxState =
  | { state: "checking" }
  | { state: "ready" }
  | { state: "unavailable"; reason: string };

/**
 * The probe's answer for ping, without the host paths it carries. Null when
 * heel doesn't say, or the vault is closed: then the agent plane never starts
 * and nothing is probed.
 */
export function sandboxState(deps: AdminDeps): SandboxState | null {
  if (deps.sandbox === undefined || deps.vault === null) return null;
  const probe = deps.sandbox();
  if (probe === null) return { state: "checking" };
  if (probe.ok) return { state: "ready" };
  return { state: "unavailable", reason: probe.message };
}

/**
 * A CLI account, or an MCP server heel starts itself, only works in the
 * sandbox: connecting one where the sandbox can't run is refused, with why.
 * With the vault closed, connecting is refused anyway, and that says why.
 */
export function sandboxRefusal(deps: AdminDeps, sandboxed: boolean): Refusal | null {
  if (!sandboxed) return null;
  const state = sandboxState(deps);
  if (state === null || state.state === "ready") return null;
  if (state.state === "checking") {
    return {
      ok: false,
      code: "invalid",
      message:
        "heel hasn't finished checking whether its sandbox runs here; try again once heel has started",
    };
  }
  return {
    ok: false,
    code: "invalid",
    message: `this needs heel's sandbox, which can't run here: ${state.reason}. ${DOCKER_POINTER}. ${NO_SANDBOX_POINTER}`,
  };
}
