import {
  type CredentialDeliveryChoice,
  ENV_DELIVERY_ON_MACOS,
  effectiveDelivery,
  envDeliveryRefusedOn,
} from "../definitions/credential-delivery.ts";
import type { AdminDeps, Refusal } from "./deps.ts";

/** Where to run heel instead, for a host whose platform has no sandbox at all. */
const PLATFORM_POINTER =
  "Run heel on Linux with bubblewrap, on macOS, or in Docker: https://useheel.dev/docs/connect#any-cli-with-heel-run";

/**
 * Pure: why the sandbox is off, as one sentence, and where else to run heel
 * only when this platform can't sandbox at all. Every other reason (bubblewrap
 * missing, a secret in heel's environment on macOS) names its own fix, so
 * pointing at "Linux or macOS" would send a Mac user to the Mac they're on.
 */
export function sandboxOffText(reason: string, code: string | undefined): string {
  const sentence = `${reason.replace(/\.$/, "")}.`;
  if (code !== "unsupported_platform") return sentence;
  return `${sentence} ${PLATFORM_POINTER}`;
}

/** What `heel status` shows: whether `heel run` and local MCP servers can work on this host. */
export type SandboxState =
  | { state: "checking" }
  | { state: "ready"; warning?: string }
  | { state: "unavailable"; reason: string; code: string };

/**
 * The probe's answer for ping, without the host paths it carries. Null when
 * heel doesn't say, or the vault is closed: then the agent plane never starts
 * and nothing is probed.
 */
export function sandboxState(deps: AdminDeps): SandboxState | null {
  if (deps.sandbox === undefined || deps.vault === null) return null;
  const probe = deps.sandbox();
  if (probe === null) return { state: "checking" };
  if (probe.ok && probe.warning !== undefined) return { state: "ready", warning: probe.warning };
  if (probe.ok) return { state: "ready" };
  return { state: "unavailable", reason: probe.message, code: probe.code };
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
    message: `this needs heel's sandbox, which can't run here: ${sandboxOffText(state.reason, state.code)}`,
  };
}

/** The delivery fields `heel connect` or `heel account set` asked for. */
export interface AskedDelivery {
  /** A CLI's command (`gh` always gets its token at heel's proxy), or a local server's absolute path. */
  command?: string | undefined;
  credentialEnv: string | null;
  credentialHosts?: readonly string[] | undefined;
  credentialDelivery?: CredentialDeliveryChoice | null | undefined;
}

/**
 * Asking for the credential in the program's environment is refused on
 * macOS, where any program of heel's user could read it there; null when
 * that isn't what was asked, or heel isn't on macOS.
 */
export function envDeliveryRefusal(
  platform: NodeJS.Platform,
  asked: AskedDelivery | undefined,
): Refusal | null {
  if (asked === undefined || asked.command === "gh" || !envDeliveryRefusedOn(platform)) {
    return null;
  }
  const delivery = effectiveDelivery({
    credentialEnv: asked.credentialEnv,
    credentialHosts: asked.credentialHosts ?? [],
    credentialDelivery: asked.credentialDelivery ?? null,
  });
  if (delivery !== "env") return null;
  return { ok: false, code: "invalid", message: ENV_DELIVERY_ON_MACOS };
}
