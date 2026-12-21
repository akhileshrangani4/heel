import type { FetchLike } from "@modelcontextprotocol/client";
import type { RulesPaths } from "../config/rules.ts";
import type { LearningThreshold } from "../core/learning.ts";
import type { ApiDeps } from "../definitions/api-deps.ts";
import type { BuiltInGoogleClient } from "../definitions/google/builtin.ts";
import type { GoogleClient } from "../definitions/google/oauth.ts";
import type { IconRefresher } from "../definitions/mcp/icon-refresh.ts";
import type { UpstreamSignIns } from "../definitions/mcp/upstream-sign-ins.ts";
import type { MicrosoftClient } from "../definitions/microsoft/oauth.ts";
import type { RulesSource } from "../gateway/pipeline/context.ts";
import type { Logger } from "../log.ts";
import type { SqliteApprovalStore } from "../store/approvals.ts";
import type { HeelDb } from "../store/db.ts";
import type { PauseStore } from "../store/pauses.ts";
import type { OidcDiscovery } from "../teams/oidc.ts";
import type { KeyCheck } from "../vault/key-check.ts";
import type { Vault } from "../vault/vault.ts";
import type { Passkeys } from "./passkeys.ts";

/** A running or parked background script, as the Agents page lists it. */
export interface BackgroundListing {
  id: string;
  agentId: string;
  agentName: string;
  status: string;
  approvalId: string | null;
  calls: number;
  startedAt: Date;
}

export interface HumanPlaneDeps {
  db: HeelDb;
  orgId: string;
  log: Logger;
  /** The plane's public origin: the WebAuthn origin, and the only origin a POST may come from. */
  publicUrl: URL;
  passkeys: Passkeys;
  approvals: SqliteApprovalStore;
  pauses: PauseStore;
  /** The rules in force, to tell a live standing approval from a lapsed one. */
  rules: RulesSource;
  /** The configured approval adapters' names, so the page can say hints are on the way. */
  hintAdapters?: readonly string[];
  /** When heel suggests rules from what people decide; absent or null turns suggestions off. */
  learning?: LearningThreshold | null;
  /** The VAPID public key devices subscribe to approval notifications with. */
  vapidPublicKey: string;
  /** The agent plane's public URL when OAuth for connectors is on; null when off. */
  agentPublicUrl: URL | null;
  /** After an account's key changes or it goes: a running local MCP server for it restarts. */
  onAccountConfigured?: (accountId: string) => void;
  /** MCP accounts' logos: looked for when one is connected or shown, served from Connections. */
  icons?: Pick<IconRefresher, "connected" | "refresh">;
  /** The tool names an MCP account's server listed last; null before heel has listed them. */
  listedTools?: (accountId: string) => readonly string[] | null;
  /** The MCP address a new agent is given, as `heel agent add` prints it. */
  agentMcpUrl?: string;
  /**
   * Sign-in to remote MCP servers that want OAuth. Null when the vault
   * is closed, since the tokens would have nowhere to go.
   */
  upstreamOAuth: { signIns: UpstreamSignIns; vault: Vault; fetch?: FetchLike } | null;
  /**
   * Checks a key the owner pasted with its service before heel stores it.
   * heel's own server passes one; when absent, keys are stored unchecked, so
   * tests never reach a real API.
   */
  checkKey?: (provider: string, key: string) => Promise<KeyCheck>;
  /**
   * Background code-mode scripts: told when an approval's decision has
   * committed, so a script parked on it resumes or ends; and the running and
   * parked scripts the owner may see and stop. Absent without code mode.
   */
  background?: {
    approvalDecided(approvalId: string): void;
    list(ownerIds: readonly string[] | null): readonly BackgroundListing[];
    stop(id: string): boolean;
    /** Whether a background script is parked on this approval: Approve then starts it again. */
    waitsOn(approvalId: string): boolean;
    /** Ends the background script parked on this approval (the approval page's Stop the script). */
    stopWaitingOn(approvalId: string): void;
  };
  /**
   * The operator's own OAuth clients, for signing in built-in mail accounts:
   * Google for Gmail, Microsoft for Outlook. Each is null when
   * heel.yaml doesn't configure it. Sign-ins share `upstreamOAuth`'s state
   * store, vault and fetch.
   */
  providerClients: { google: GoogleClient | null; microsoft: MicrosoftClient | null };
  /**
   * heel's own Google client, used when `providerClients.google`
   * is null: Gmail and Calendar then sign in through a loopback redirect on
   * heel's host, with a paste-back for browsers elsewhere. Null in a build
   * without one; absent in tests that don't need it.
   */
  builtInGoogle?: BuiltInGoogleClient | null;
  /**
   * Team sign-in: the IdP's client, discovered on first use, and the
   * name the sign-in page shows. Null on single-user installs.
   */
  oidc?: { client: () => Promise<OidcDiscovery>; name: string } | null;
  /**
   * The owner rules files, for adding the rules an agent proposed, and a
   * reload so they take effect at once. Absent where heel has no rules files
   * of its own to write, which turns adding off.
   */
  /** `reload` says whether every rules file loaded, so what was just saved is in force. */
  ruleFiles?: { paths: RulesPaths; reload: () => boolean | void };
  /** Every path of heel's own state (`heelStatePaths`); no agent work root may overlap one. */
  statePaths?: readonly string[];
  /** `heel serve --watch`: rows with no stored mode behave as shadow. */
  watchFallback: boolean;
  /** Resolves a host name to its addresses; tests pass a fake. Defaults to DNS. */
  resolveHost?: (host: string) => Promise<readonly string[]>;
  /**
   * Reads a hidden message's sender and subject for its owner (ADR 0010):
   * the vault and fetch the built-in services use. Absent when the vault
   * isn't open.
   */
  hiddenLookup?: ApiDeps;
  now: () => Date;
}
