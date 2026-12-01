import { AgentError } from "../store/agents.ts";
import { countPushDevices } from "../store/push-devices.ts";
import { passkeyCounts } from "../store/retired-passkeys.ts";
import { relyingPartyFor } from "../web/passkeys.ts";
import { accountMethods } from "./account-methods.ts";
import { AGENT_ERROR_CODES, agentMethods } from "./agent-methods.ts";
import type { AdminDeps, AdminMethodHandlers, Refusal } from "./deps.ts";
import { oversightMethods } from "./oversight-methods.ts";
import { type AdminRequest, adminError, adminOk } from "./protocol.ts";
import { sandboxState } from "./sandbox-state.ts";
import type { AdminHandler } from "./server.ts";
import { userMethods } from "./user-methods.ts";

function vaultState(deps: AdminDeps): "open" | "unavailable" {
  if (deps.vault) return "open";
  return "unavailable";
}

/** How many passkeys work at heel's address now, and how many an address move retired. */
function usablePasskeys(deps: AdminDeps): { passkeys: number; retiredPasskeys: number } {
  const counts = passkeyCounts(deps.db, deps.orgId, relyingPartyFor(deps.publicUrl).id);
  return { passkeys: counts.usable, retiredPasskeys: counts.retired };
}

/** One function per admin method; what each returns is that method's result (`AdminResults`). */
function handlersFor(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    ping: () => ({
      version: deps.version,
      vault: vaultState(deps),
      // For `heel stop` and `heel update`: which process to signal, and
      // whether it runs in the background where heel may restart it.
      pid: process.pid,
      background: deps.background ?? false,
      // For `heel status`, and an agent setting heel up: whether anyone can approve yet.
      // Passkeys and devices made at an old address can't be used here: only the rest count.
      ...usablePasskeys(deps),
      notifiedDevices: countPushDevices(db, orgId, deps.publicUrl.origin),
      // For `heel status`: a heel whose code mode can't run says so, not just "running".
      codeMode: deps.codeMode?.() ?? null,
      // For `heel status`: whether `heel run` and local MCP servers can work on this host.
      sandbox: sandboxState(deps),
    }),
    ...agentMethods(deps, now),
    ...accountMethods(deps, now),
    ...userMethods(deps, now),
    ...oversightMethods(deps, now),
  } satisfies AdminMethodHandlers;
}

export type AdminHandlers = ReturnType<typeof handlersFor>;

/** Handlers return their result or a `Refusal`; no result has `ok: false`. */
function isRefusal(value: unknown): value is Refusal {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === false;
}

/**
 * Admin methods over the store. Expected failures (a taken name, an unknown
 * agent) become typed error responses; anything else propagates so the
 * server logs it and answers `internal`.
 */
export function createAdminHandler(deps: AdminDeps): AdminHandler {
  const now = deps.now ?? (() => new Date());
  return (request) => {
    try {
      // TypeScript can't pair the method with its handler's request type, so widen it.
      const handle = handlersFor(deps, now())[request.method] as (request: AdminRequest) => unknown;
      const result = handle(request);
      if (isRefusal(result)) return adminError(result.code, result.message);
      return adminOk(result);
    } catch (error) {
      // The store's expected failures still arrive thrown.
      if (error instanceof AgentError) {
        return adminError(AGENT_ERROR_CODES[error.code], error.message);
      }
      throw error;
    }
  };
}
