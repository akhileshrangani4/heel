import { AgentError, type AgentErrorCode } from "../store/agents.ts";
import { countPushDevices } from "../store/notifications.ts";
import { countPasskeys } from "../store/people.ts";
import { SharingError } from "../store/sharing.ts";
import { ConnectError, type ConnectErrorCode } from "../vault/connect-error.ts";
import { EnrollmentError } from "../web/enrollments.ts";
import { accountMethods } from "./account-methods.ts";
import { agentMethods } from "./agent-methods.ts";
import type { AdminDeps, AdminMethodHandlers, Refusal } from "./deps.ts";
import { oversightMethods } from "./oversight-methods.ts";
import { type AdminErrorCode, type AdminRequest, adminError, adminOk } from "./protocol.ts";
import type { AdminHandler } from "./server.ts";
import { userMethods } from "./user-methods.ts";

const AGENT_ERROR_CODES: Record<AgentErrorCode, AdminErrorCode> = {
  invalid_name: "invalid",
  name_taken: "conflict",
  not_found: "not_found",
  revoked: "conflict",
};

const CONNECT_ERROR_CODES: Record<ConnectErrorCode, AdminErrorCode> = {
  invalid_alias: "invalid",
  unknown_provider: "invalid",
  invalid_settings: "invalid",
  alias_taken: "conflict",
  not_found: "not_found",
  vault_unavailable: "vault_unavailable",
};

const SHARING_ERROR_CODES: Record<SharingError["code"], AdminErrorCode> = {
  unknown_account: "not_found",
  unknown_user: "not_found",
  invalid: "invalid",
};

const ENROLLMENT_ERROR_CODES: Record<EnrollmentError["code"], AdminErrorCode> = {
  unknown_user: "not_found",
  user_disabled: "conflict",
};

function vaultState(deps: AdminDeps): "open" | "unavailable" {
  if (deps.vault) return "open";
  return "unavailable";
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
      passkeys: countPasskeys(db, orgId),
      notifiedDevices: countPushDevices(db, orgId),
      // For `heel status`: a heel whose code mode can't run says so, not just "running".
      codeMode: deps.codeMode?.() ?? null,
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
      // The store's and enrollment's expected failures still arrive thrown.
      if (error instanceof AgentError) {
        return adminError(AGENT_ERROR_CODES[error.code], error.message);
      }
      if (error instanceof ConnectError) {
        return adminError(CONNECT_ERROR_CODES[error.code], error.message);
      }
      if (error instanceof SharingError) {
        return adminError(SHARING_ERROR_CODES[error.code], error.message);
      }
      if (error instanceof EnrollmentError) {
        return adminError(ENROLLMENT_ERROR_CODES[error.code], error.message);
      }
      throw error;
    }
  };
}
