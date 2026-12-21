import type { BackgroundRunner } from "../codemode/background.ts";
import type { CodeModeCheck } from "../codemode/self-test.ts";
import type { HeelConfig } from "../config/resolve.ts";
import type { RulesHolder } from "../config/rules-reload.ts";
import { heelStatePaths } from "../config/state-paths.ts";
import type { IconRefresher } from "../definitions/mcp/icon-refresh.ts";
import { sandboxLauncher } from "../definitions/mcp/launch.ts";
import { UpstreamPool } from "../definitions/mcp/upstream.ts";
import type { SignInOutcomes } from "../definitions/mcp/upstream-sign-ins.ts";
import { definitionRegistry } from "../definitions/registry.ts";
import { createAgentApp } from "../gateway/app.ts";
import { runApprovalHints } from "../gateway/approval-hints.ts";
import { createMcpSurface } from "../gateway/mcp/server.ts";
import { DEFAULT_APPROVAL_WAIT } from "../gateway/mcp/wait.ts";
import { createPipeline } from "../gateway/pipeline/pipeline.ts";
import type { ApprovalAdapter } from "../gateway/pipeline/ports.ts";
import { defaultTotalSandboxes, SandboxSlots } from "../gateway/sandbox-slots.ts";
import type { Logger } from "../log.ts";
import { defaultLooksLikeJudge } from "../lookslike/judge.ts";
import { logAdminAlerts } from "../notify/admin-alerts.ts";
import type { Notifier } from "../notify/notifier.ts";
import {
  probeSandbox,
  type SandboxHost,
  type SandboxProbe,
  startSandboxed,
} from "../runner/index.ts";
import { workRootsOf } from "../store/agents.ts";
import { SqliteApprovalStore } from "../store/approvals.ts";
import type { HeelDb } from "../store/db.ts";
import { purgeExpiredParked } from "../store/parked-scripts.ts";
import { SqlitePauseStore } from "../store/pauses.ts";
import type { Vault } from "../vault/vault.ts";
import type { Closer } from "./closers.ts";
import { codeModeWorkers } from "./code-mode.ts";
import { boundUrl, closeHttp, listenHttp, type PlaneState } from "./listen.ts";

/** What the agent plane fills in as it starts, for the admin socket and the human plane. */
export interface AgentPlaneHandles {
  evictLocalServer: (accountId: string) => void;
  /** The tool names an MCP account's server listed last: rules naming others get a warning. */
  listedTools: (accountId: string) => readonly string[] | null;
  backgroundRunner: BackgroundRunner | null;
  /** Whether code mode can run, checked once the agent plane starts; `heel status` shows it. */
  codeModeCheck: CodeModeCheck | null;
  /** The boot probe's answer, once the agent plane has made it: `heel connect` and `heel status` read it. */
  sandbox: SandboxProbe | null;
}

export interface AgentPlaneInput {
  config: HeelConfig;
  db: HeelDb;
  orgId: string;
  log: Logger;
  version: string;
  now: () => Date;
  vault: Vault;
  rules: RulesHolder;
  watch: boolean;
  approvalAdapters: ApprovalAdapter[];
  notifier: Notifier;
  installDir: string;
  /** heel's own environment: on macOS a secret in it keeps the sandbox off. */
  env: Readonly<Record<string, string | undefined>>;
  handles: AgentPlaneHandles;
  /** How owners' sign-ins ended, from the Connections page: heel_accounts reports a failed one. */
  signIns: SignInOutcomes;
  closers: Closer[];
  /** Told when the pool connects to a server, to keep its logo. */
  icons: IconRefresher;
}

/** The agent plane, with an open vault: what agents call through MCP, the HTTP proxy and `heel run`. */
function sandboxHost(sandbox: SandboxProbe): SandboxHost | null {
  if (sandbox.ok) return sandbox.host;
  return null;
}

/** OAuth for connectors, on when heel.yaml names `agent_public_url`. */
function connectorOAuth(
  config: HeelConfig,
): { agentPublicUrl: URL; authorizationServer: URL } | null {
  if (config.agentPublicUrl === null) return null;
  return { agentPublicUrl: config.agentPublicUrl, authorizationServer: config.publicUrl };
}

export async function startAgentPlane(input: AgentPlaneInput): Promise<PlaneState> {
  const { config, db, orgId, log, version, now, vault, rules, watch, handles, closers } = input;
  const { approvalAdapters, notifier } = input;
  // Local (stdio) MCP servers run in the sandbox; without it their calls are denied.
  // On macOS every sandbox profile denies heel's home and every other file of its state.
  const sandbox = await probeSandbox({
    protect: heelStatePaths(config),
    environment: input.env,
  });
  handles.sandbox = sandbox;
  if (!sandbox.ok) {
    log.warn({ reason: sandbox.code }, `sandbox unavailable: ${sandbox.message}`);
  } else if (sandbox.warning !== undefined) {
    log.warn(`sandbox: ${sandbox.warning}`);
  }
  const pauseStore = new SqlitePauseStore();
  // One count for code mode, `heel run` and local MCP servers: each is a sandbox.
  const slots = new SandboxSlots({
    perAgent: config.sandboxes.perAgent,
    total: config.sandboxes.total ?? defaultTotalSandboxes(),
  });
  const upstream = new UpstreamPool({
    vault,
    log,
    slots,
    // A pooled server's requests between calls: covered by global, owner, account or provider pauses.
    paused: (account) =>
      pauseStore.find(db, {
        orgId: account.orgId,
        agentId: "",
        ownerId: account.ownerId,
        account: account.alias,
        provider: account.provider,
      }) !== null,
    oauth: { db, vault, publicUrl: config.publicUrl, now },
    onConnected: (account, server) => input.icons.serverConnected(account, server?.icons),
    ...(sandbox.ok && {
      launchStdio: sandboxLauncher({
        host: sandbox.host,
        home: config.home,
        start: startSandboxed,
        log,
      }),
    }),
  });
  handles.evictLocalServer = (accountId) => upstream.evict(accountId);
  handles.listedTools = (accountId) => upstream.listedTools(accountId);
  closers.push(() => upstream.close());
  const looksLike = defaultLooksLikeJudge((error) =>
    log.error(
      { error },
      "looks_like model didn't load; every message a looks_like entry covers is hidden",
    ),
  );
  const definitions = definitionRegistry({
    upstream,
    gmail: { vault, fetch },
    outlook: { vault, fetch },
    googleCalendar: { vault, fetch },
    slack: { vault, fetch },
    notion: { vault, fetch },
    stripe: { vault, fetch },
    linear: { vault, fetch },
    http: { vault, fetch },
    github: { vault, fetch },
    // `heel run`: every command runs in the sandbox, so without it each is denied.
    cli: {
      vault,
      sandbox: sandboxHost(sandbox),
      start: startSandboxed,
      workRoots: (orgId, agentId) => workRootsOf(db, orgId, agentId),
      fetch,
      paused: (target) => pauseStore.find(db, target) !== null,
    },
  });
  const pipeline = createPipeline({
    db,
    rules,
    definitions,
    pauses: new SqlitePauseStore(),
    approvals: new SqliteApprovalStore(),
    log,
    alerts: logAdminAlerts(log),
    watch,
    now,
    onApprovalRequested: (approvalId) => {
      // Advice for the approval page: started after the agent has its
      // answer, never awaited, and it can't change the request.
      setImmediate(() => {
        void runApprovalHints(
          { db, orgId, adapters: approvalAdapters, log, now },
          approvalId,
        ).catch((error) => log.error({ error, approvalId }, "approval hints failed"));
      });
      notifier.approvalRequested(approvalId);
    },
    looksLike,
    sealHidden: (context, plaintext) => vault.sealBytes(context, plaintext),
    digestHidden: (context, data) => vault.digestBytes(context, data),
  });
  const { codeWorker, check, closeHelper } = codeModeWorkers(sandbox, input.installDir, log);
  handles.codeModeCheck = check;
  closers.push(() => check.close());
  // Parked scripts whose approvals expired while heel was down go now.
  purgeExpiredParked(db, now());
  const mcp = createMcpSurface({
    db,
    // The setup prompt tells the owner where to approve.
    approvalsUrl: new URL("/approvals", config.publicUrl).href,
    connectionsUrl: new URL("/connections", config.publicUrl).href,
    signIns: input.signIns,
    pipeline,
    definitions,
    log,
    version,
    now,
    slots,
    // Tell the owner a proposal is waiting, the same way as a request.
    onRuleProposal: (proposalId) => notifier.ruleProposed(proposalId),
    listedTools: (accountId) => upstream.listedTools(accountId),
    // heel_history suggests the same rules the owner's pages do.
    learning: { rules, threshold: config.learning },
    onAgentRequest: (requestId) => notifier.agentRequested(requestId),
    // A call that asks is held open until the owner decides, so the agent carries on by itself.
    approvalWait: DEFAULT_APPROVAL_WAIT,
    codeWorker,
    // An asking script is saved, sealed with the vault, so the agent can resume it.
    parking: { sealer: vault },
  });
  handles.backgroundRunner = mcp.background;
  // Scripts a previous run left running end; parked ones decided meanwhile resume or end.
  handles.backgroundRunner?.recover();
  closers.push(() => mcp.close());
  const app = createAgentApp({
    http: { db, pipeline, log },
    db,
    log,
    now,
    mcp,
    run: { pipeline, sandbox: sandbox.ok, slots },
    hosts: [config.listen.agent.host],
    oauth: connectorOAuth(config),
  });
  const server = await listenHttp(app.fetch, config.listen.agent);
  closers.push(() => closeHttp(server));
  // Registered last, so it runs first: a script still running gets its last step while
  // its client can still read the result, with the calls that already ran.
  if (closeHelper !== null) closers.push(closeHelper);
  const agent: PlaneState = { state: "listening", url: boundUrl(server) };
  log.info({ url: agent.url }, "agent plane listening");
  return agent;
}
