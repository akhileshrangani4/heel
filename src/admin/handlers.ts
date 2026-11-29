import { count, eq } from "drizzle-orm";
import { AgentError, type AgentErrorCode } from "../gateway/agents.ts";
import { pushSubscriptions } from "../store/schema/notifications.ts";
import { passkeys } from "../store/schema/org.ts";
import { SharingError } from "../store/sharing.ts";
import { ConnectError, type ConnectErrorCode } from "../vault/connect-error.ts";
import { EnrollmentError } from "../web/enrollments.ts";
import { accountMethods } from "./account-methods.ts";
import { agentMethods } from "./agent-methods.ts";
import { type AdminDeps, type AdminMethodHandlers, Refused } from "./deps.ts";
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

/** One function per admin method; what each returns is that method's result (`AdminResults`). */
function handlersFor(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    ping: () => ({
      version: deps.version,
      vault: deps.vault ? "open" : "unavailable",
      // For `heel stop` and `heel update`: which process to signal, and
      // whether it runs in the background where heel may restart it.
      pid: process.pid,
      background: deps.background ?? false,
      // For `heel status`, and an agent setting heel up: whether anyone can approve yet.
      passkeys:
        db.select({ n: count() }).from(passkeys).where(eq(passkeys.orgId, orgId)).get()?.n ?? 0,
      notifiedDevices:
        db
          .select({ n: count() })
          .from(pushSubscriptions)
          .where(eq(pushSubscriptions.orgId, orgId))
          .get()?.n ?? 0,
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
      return adminOk(handle(request));
    } catch (error) {
      if (error instanceof Refused) return adminError(error.code, error.message);
      if (error instanceof AgentError) {
        return adminError(AGENT_ERROR_CODES[error.code], error.message);
      }
      if (error instanceof ConnectError) {
        return adminError(CONNECT_ERROR_CODES[error.code], error.message);
      }
      if (error instanceof SharingError) {
        return adminError(error.code === "invalid" ? "invalid" : "not_found", error.message);
      }
      if (error instanceof EnrollmentError) {
        return adminError(error.code === "unknown_user" ? "not_found" : "conflict", error.message);
      }
      throw error;
    }
  };
}
