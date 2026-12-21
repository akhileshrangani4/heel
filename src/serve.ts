import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAdminHandler } from "./admin/handlers.ts";
import { startAdminServer } from "./admin/server.ts";
import { SiemSink } from "./audit/siem.ts";
import type { HeelConfig } from "./config/resolve.ts";
import { rulesPaths } from "./config/rules.ts";
import type { RulesHolder } from "./config/rules-reload.ts";
import { heelStatePaths } from "./config/state-paths.ts";
import { builtInGoogleClient } from "./definitions/google/builtin.ts";
import { IconRefresher } from "./definitions/mcp/icon-refresh.ts";
import { UpstreamSignIns } from "./definitions/mcp/upstream-sign-ins.ts";
import { superviseTunnel } from "./gateway/tunnel.ts";
import type { Logger } from "./log.ts";
import { logAdminAlerts } from "./notify/admin-alerts.ts";
import { Notifier } from "./notify/notifier.ts";
import { notifySetup } from "./notify/setup.ts";
import type { ExposureFacts } from "./security/exposure.ts";
import { type AgentPlaneHandles, startAgentPlane } from "./serve/agent-plane.ts";
import { loadApprovalAdapters, loadProviderClients } from "./serve/clients.ts";
import { type Closer, runClosers } from "./serve/closers.ts";
import { startHumanPlane } from "./serve/human-plane.ts";
import type { PlaneState } from "./serve/listen.ts";
import { openVault, refresherLookup, type VaultOpening } from "./serve/open-vault.ts";
import { startRules } from "./serve/rules.ts";
import { logBootWarnings, publicUrlPortProblem } from "./serve/warnings.ts";
import { openStore } from "./store/db.ts";
import { pruneHidden } from "./store/hidden-messages.ts";
import { ensureInstall, ensureLocalOwner } from "./store/install.ts";
import { noticeRuleFiles } from "./store/rule-changes.ts";
import { listAccounts } from "./vault/connect.ts";
import type { Vault } from "./vault/vault.ts";

export interface RunningHeel {
  planes: {
    agent: PlaneState;
    human: PlaneState;
    admin: { state: "listening"; path: string };
  };
  /** The rule set in force, swapped atomically on every valid edit. */
  rules: RulesHolder;
  /** `heel serve --watch`: owner-rule and default-deny outcomes are logged, then run (I-71). */
  watch: boolean;
  /** Stops every listener, then closes the store. Safe to call more than once. */
  close(): Promise<void>;
}

export interface StartOptions {
  config: HeelConfig;
  env: Readonly<Record<string, string | undefined>>;
  log: Logger;
  version: string;
  /** Global watch mode (`heel serve --watch`). */
  watch?: boolean;
  /** How long the rules watcher waits for an editor to finish writing. */
  rulesDebounceMs?: number;
  now?: () => Date;
}

/** heel's install directory (the repo root): mounted read-only into the code-mode worker. */
const INSTALL_DIR = fileURLToPath(new URL("..", import.meta.url));

function openedVault(opening: VaultOpening): Vault | null {
  if (opening.ok) return opening.vault;
  return null;
}

/** What `exposureWarnings` needs to know about this process and its home. */
function exposureFacts(config: HeelConfig): ExposureFacts {
  let homeOwnerUid: number | null = null;
  try {
    homeOwnerUid = statSync(config.home).uid;
  } catch {
    // A home that doesn't exist yet is created later, by this user.
    homeOwnerUid = process.getuid?.() ?? null;
  }
  return {
    listen: config.listen,
    home: resolve(config.home),
    uid: process.getuid?.() ?? null,
    homeOwnerUid,
    userHome: homedir(),
    container: process.env["HEEL_CONTAINER"] === "1",
    ...(config.tunnel.cloudflare !== null && { publicTunnel: tunnelPlanes(config) }),
  };
}

/** What the tunnel routes: the agent plane only when `agent_public_url` names an address for it. */
function tunnelPlanes(config: HeelConfig): NonNullable<ExposureFacts["publicTunnel"]> {
  if (config.agentPublicUrl === null) return "approval_page";
  return "both_planes";
}

/**
 * `heel serve`: opens the store and vault, then binds the admin socket, the
 * human plane and the agent plane.
 *
 * The admin socket binds first, so a second heel on the same install stops
 * before it touches a TCP port. A plane that can't run safely is refused
 * while the others start: with no usable master key the agent plane stays
 * down, and a non-https public URL keeps the human plane down. A listener
 * that fails to bind aborts the whole boot.
 */
export async function startHeel(options: StartOptions): Promise<RunningHeel> {
  const { config, log, version } = options;
  const now = options.now ?? (() => new Date());
  const store = openStore(config.databasePath);
  const closers: Closer[] = [() => store.close()];

  try {
    const { orgId } = ensureInstall(store.db, now());
    // Single-user install: OIDC sign-in creates users instead.
    ensureLocalOwner(store.db, orgId, now());

    logBootWarnings(log, store.db, orgId, exposureFacts(config), now);

    const rules = startRules(
      options,
      closers,
      () => {
        try {
          noticeRuleFiles(store.db, orgId, rulesPaths(config.home), now());
        } catch (err) {
          log.warn({ err }, "couldn't record a rules file change in the history");
        }
      },
      () => listAccounts(store.db, orgId),
    );
    const watch = options.watch ?? false;
    if (watch) log.warn("watch mode: owner-rule and default-deny outcomes are logged, then run");

    // The operator's own OAuth clients sign built-in mail accounts in and
    // refresh their tokens: Google for Gmail, Microsoft for Outlook. A configured client whose secret is missing stops the boot,
    // rather than letting every account of that provider lapse.
    const providerClients = loadProviderClients(config, options.env);
    // heel's own Google client, for when heel.yaml names none.
    const builtInGoogle = builtInGoogleClient();
    const approvalAdapters = loadApprovalAdapters(config, options.env);
    const refreshers = refresherLookup(providerClients, builtInGoogle, now);
    const opening = openVault(store.db, options, now, refreshers);
    const vault = openedVault(opening);

    // MCP accounts' logos, looked for in the background when connected and by the pool.
    const icons = new IconRefresher({ db: store.db, log, now });
    // The agent plane starts later; the admin socket and the human plane reach it through these.
    const agentPlane: AgentPlaneHandles = {
      evictLocalServer: () => {},
      listedTools: () => null,
      backgroundRunner: null,
      codeModeCheck: null,
      sandbox: null,
    };
    const admin = await startAdminServer({
      path: config.adminSocketPath,
      keyFile: config.adminKeyFile,
      handle: createAdminHandler({
        db: store.db,
        orgId,
        vault,
        background: options.env["HEEL_BACKGROUND"] === "1",
        teamSignIn: config.oidc != null,
        version,
        publicUrl: config.publicUrl,
        home: config.home,
        statePaths: heelStatePaths(config),
        now,
        // The pool exists only once the agent plane is up; until then nothing is running to stop.
        onAccountConfigured: (accountId) => agentPlane.evictLocalServer(accountId),
        onAccountConnected: (accountId) => icons.connected(accountId),
        listedTools: (accountId) => agentPlane.listedTools(accountId),
        backgroundScripts: {
          list: () => agentPlane.backgroundRunner?.list(orgId, null) ?? [],
          stopAgent: (agentId) => agentPlane.backgroundRunner?.stopAgent(orgId, agentId),
        },
        codeMode: () => agentPlane.codeModeCheck?.health() ?? null,
        sandbox: () => agentPlane.sandbox,
        signIns: {
          google: providerClients.google !== null || builtInGoogle !== null,
          microsoft: providerClients.microsoft !== null,
        },
      }),
      log,
    });
    closers.push(() => admin.close());

    // Sign-ins to remote MCP servers that want OAuth, shared by the
    // Connections page and the upstream pool.
    const upstreamSignIns = new UpstreamSignIns();

    // Approval notifications. The pipeline below hands each new request
    // to `notifier.approvalRequested`.
    const notify = notifySetup(config.notify, options.env);
    const notifier = new Notifier({
      db: store.db,
      orgId,
      log,
      publicUrl: config.publicUrl,
      senders: notify.senders,
      now,
    });
    notifier.start();
    closers.push(() => notifier.stop());
    log.info({ channels: [...notifier.channels] }, "notifications ready");

    // The owner's log of hidden messages keeps 30 days; heel may have been
    // down past some rows' time.
    pruneHidden(store.db, now());

    const portProblem = publicUrlPortProblem(config);
    if (portProblem !== null) log.warn({ code: "public_url_port" }, portProblem);

    const boot = { config, db: store.db, orgId, log, now, rules, watch, closers, icons };
    const human = await startHumanPlane({
      ...boot,
      env: options.env,
      vault,
      approvalAdapters,
      providerClients,
      builtInGoogle,
      upstreamSignIns,
      vapidPublicKey: notify.vapidPublicKey,
      agentPlane,
    });

    let agent: PlaneState;
    if (!opening.ok) {
      agent = { state: "refused", reason: `vault unavailable: ${opening.message}` };
      log.error({ reason: agent.reason }, "agent plane refused");
    } else {
      agent = await startAgentPlane({
        ...boot,
        vault: opening.vault,
        version,
        approvalAdapters,
        notifier,
        installDir: INSTALL_DIR,
        env: options.env,
        handles: agentPlane,
        signIns: upstreamSignIns,
      });
    }

    // The SIEM sink only reads the audit log on its own timer, so its state
    // never reaches a decision.
    if (config.audit.siem) {
      const siem = new SiemSink({
        db: store.db,
        orgId,
        config: config.audit.siem,
        env: options.env,
        log,
        alerts: logAdminAlerts(log),
        now,
      });
      siem.start();
      closers.push(() => siem.close());
      log.info({ sink: config.audit.siem.url.href }, "SIEM sink started");
    }

    // The Cloudflare tunnel heel init set up, last: only once this heel owns the admin
    // socket and both planes listen, so a second heel never starts a second tunnel. Being
    // last, it's also the first thing stopped on shutdown.
    if (config.tunnel.cloudflare !== null) {
      const tunnel = superviseTunnel({ config: config.tunnel.cloudflare.config, log });
      closers.push(() => tunnel.stop());
    }

    let closing: Promise<void> | null = null;
    return {
      planes: { agent, human, admin: { state: "listening", path: admin.path } },
      rules,
      watch,
      close: () => {
        closing ??= runClosers(closers);
        return closing;
      },
    };
  } catch (error) {
    try {
      await runClosers(closers);
    } catch (cleanupError) {
      log.error({ err: cleanupError }, "cleanup after a failed boot also failed");
    }
    throw error;
  }
}
