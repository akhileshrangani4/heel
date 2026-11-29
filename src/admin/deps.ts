import { and, eq } from "drizzle-orm";
import type { CodeModeHealth } from "../codemode/self-test.ts";
import type { ConfiguredSignIns } from "../definitions/sign-in-setup.ts";
import type { HeelDb } from "../store/db.ts";
import { LOCAL_OWNER_NAME } from "../store/install.ts";
import { users } from "../store/schema/org.ts";
import type { Vault } from "../vault/vault.ts";
import type { AdminErrorCode, AdminMethod, AdminRequestOf } from "./protocol.ts";

export interface AdminDeps {
  db: HeelDb;
  orgId: string;
  /** Null when no master key is configured; credential writes are refused. */
  vault: Vault | null;
  version: string;
  /** The human plane's public origin; enrollment links point at it. */
  publicUrl: URL;
  /** heel's own state directory; no agent work root may overlap it. */
  home?: string;
  /** `heel account set` changed how an account's server runs: stop the one running now. */
  onAccountConfigured?: (accountId: string) => void;
  /**
   * Which sign-in clients (`providers.google`, `providers.microsoft`) heel
   * started with, so `heel connect gmail` can say when its owner can't sign
   * in yet. Left out, connect says nothing about it.
   */
  signIns?: ConfiguredSignIns;
  /**
   * Background code-mode scripts: listed by `heel status`, and stopped
   * when their agent is revoked or its token rotated. Absent without code mode.
   */
  backgroundScripts?: {
    list(): readonly { id: string; agentName: string; status: string; calls: number }[];
    stopAgent(agentId: string): void;
  };
  /**
   * Whether code mode can run, from the check heel makes as the agent plane
   * starts (`codemode/self-test.ts`): shown by `heel status`. Null, or left
   * out, when the agent plane isn't up.
   */
  codeMode?: () => CodeModeHealth | null;
  /** Started by `heel start` (it sets HEEL_BACKGROUND=1), so `heel update` may restart it. */
  background?: boolean;
  /** People sign in with an IdP: they join by signing in, so `heel user add` is refused. */
  teamSignIn?: boolean;
  now?: () => Date;
}

/** One function per admin method, each taking that method's request. */
export type AdminMethodHandlers = { [M in AdminMethod]: (request: AdminRequestOf<M>) => unknown };

/** An expected refusal, answered as an error response with its code. */
export class Refused extends Error {
  override readonly name = "Refused";
  readonly code: AdminErrorCode;
  constructor(code: AdminErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function resolveOwner(db: HeelDb, orgId: string, name: string | undefined): string {
  const ownerName = name ?? LOCAL_OWNER_NAME;
  const row = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.name, ownerName)))
    .get();
  if (!row) throw new Refused("not_found", `no user named "${ownerName}"`);
  return row.id;
}
