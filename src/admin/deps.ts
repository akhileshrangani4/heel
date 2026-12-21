import type { CodeModeHealth } from "../codemode/self-test.ts";
import type { ConfiguredSignIns } from "../definitions/sign-in-setup.ts";
import type { SandboxProbe } from "../runner/index.ts";
import type { HeelDb } from "../store/db.ts";
import { LOCAL_OWNER_NAME } from "../store/install.ts";
import { findPersonNamed } from "../store/people.ts";
import type { Failure } from "../util/result.ts";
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
  /** heel's own state directory. */
  home?: string;
  /** The platform heel runs on; `process.platform` unless a test says otherwise. */
  platform?: NodeJS.Platform;
  /** Every path of heel's own state (`heelStatePaths`); no agent work root may overlap one. */
  statePaths?: readonly string[];
  /** `heel account set` changed how an account's server runs: stop the one running now. */
  onAccountConfigured?: (accountId: string) => void;
  /** An account was connected: heel looks for its logo in the background. */
  onAccountConnected?: (accountId: string) => void;
  /** The tool names an MCP account's server listed last; null before heel has listed them. */
  listedTools?: (accountId: string) => readonly string[] | null;
  /**
   * Which sign-in clients (`providers.google`, `providers.microsoft`) heel
   * started with, so `heel connect gmail` can say when its owner can't sign
   * in yet. Left out, connect says nothing about it.
   */
  signIns?: ConfiguredSignIns;
  /**
   * Background code-mode scripts: listed by `heel status`, and stopped
   * when their agent is revoked, renamed or its token rotated. Absent without code mode.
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
  /**
   * Whether this host can run the sandbox, from the probe heel makes as the
   * agent plane starts: `heel connect cli` and `--command` are refused
   * without it, and `heel status` shows it. Null until the probe has run.
   * Left out, connect doesn't check.
   */
  sandbox?: () => SandboxProbe | null;
  /** Started by `heel start` (it sets HEEL_BACKGROUND=1), so `heel update` may restart it. */
  background?: boolean;
  /** People sign in with an IdP: they join by signing in, so `heel user add` is refused. */
  teamSignIn?: boolean;
  now?: () => Date;
}

/** An expected refusal, answered as an error response with its code. */
export type Refusal = Failure<AdminErrorCode>;

/**
 * One function per admin method, each taking that method's request. It
 * returns the method's result, or a `Refusal`.
 */
export type AdminMethodHandlers = { [M in AdminMethod]: (request: AdminRequestOf<M>) => unknown };

export function resolveOwner(
  db: HeelDb,
  orgId: string,
  name: string | undefined,
): { ok: true; ownerId: string } | Failure<"not_found"> {
  const ownerName = name ?? LOCAL_OWNER_NAME;
  const owner = findPersonNamed(db, orgId, ownerName);
  if (owner === null) {
    return { ok: false, code: "not_found", message: `no user named "${ownerName}"` };
  }
  return { ok: true, ownerId: owner.id };
}
