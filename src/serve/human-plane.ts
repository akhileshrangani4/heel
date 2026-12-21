import type { HeelConfig } from "../config/resolve.ts";
import type { RulesHolder } from "../config/rules-reload.ts";
import { humanPlaneUrlProblem } from "../config/schema.ts";
import { heelStatePaths } from "../config/state-paths.ts";
import type { BuiltInGoogleClient } from "../definitions/google/builtin.ts";
import type { IconRefresher } from "../definitions/mcp/icon-refresh.ts";
import type { UpstreamSignIns } from "../definitions/mcp/upstream-sign-ins.ts";
import { agentMcpUrl } from "../gateway/mcp-url.ts";
import type { ApprovalAdapter } from "../gateway/pipeline/ports.ts";
import type { Logger } from "../log.ts";
import { SqliteApprovalStore } from "../store/approvals.ts";
import type { HeelDb } from "../store/db.ts";
import { SqlitePauseStore } from "../store/pauses.ts";
import { dropPushSubscriptionsMadeElsewhere } from "../store/push-devices.ts";
import { checkKey } from "../vault/key-check.ts";
import type { Vault } from "../vault/vault.ts";
import { createHumanApp } from "../web/app.ts";
import { Passkeys, relyingPartyFor } from "../web/passkeys.ts";
import type { AgentPlaneHandles } from "./agent-plane.ts";
import { type ProviderClients, teamSignIn } from "./clients.ts";
import type { Closer } from "./closers.ts";
import { boundUrl, closeHttp, listenHttp, type PlaneState } from "./listen.ts";
import { logRulesOutcome } from "./rules.ts";

export interface HumanPlaneInput {
  config: HeelConfig;
  env: Readonly<Record<string, string | undefined>>;
  db: HeelDb;
  orgId: string;
  log: Logger;
  now: () => Date;
  vault: Vault | null;
  rules: RulesHolder;
  watch: boolean;
  approvalAdapters: ApprovalAdapter[];
  providerClients: ProviderClients;
  builtInGoogle: BuiltInGoogleClient | null;
  upstreamSignIns: UpstreamSignIns;
  vapidPublicKey: string;
  agentPlane: AgentPlaneHandles;
  closers: Closer[];
  icons: IconRefresher;
}

/** Signing in to an MCP server's OAuth stores its tokens, so it needs the vault. */
function upstreamOAuth(
  signIns: UpstreamSignIns,
  vault: Vault | null,
): { signIns: UpstreamSignIns; vault: Vault } | null {
  if (vault === null) return null;
  return { signIns, vault };
}

/** The human plane: approvals, Connections and settings. Refused when the public URL isn't safe to serve. */
export async function startHumanPlane(input: HumanPlaneInput): Promise<PlaneState> {
  const { config, env, db, orgId, log, now, vault, rules, watch, agentPlane, closers } = input;
  const { approvalAdapters, providerClients, builtInGoogle, upstreamSignIns } = input;
  const urlProblem = humanPlaneUrlProblem(config.publicUrl);
  if (urlProblem) {
    log.error({ reason: urlProblem }, "human plane refused");
    return { state: "refused", reason: urlProblem };
  }
  const dropped = dropPushSubscriptionsMadeElsewhere(db, config.publicUrl.origin);
  if (dropped > 0) log.info({ devices: dropped }, "dropped devices subscribed at an old address");
  const humanApp = createHumanApp({
    db,
    orgId,
    hintAdapters: approvalAdapters.map((adapter) => adapter.name),
    log,
    publicUrl: config.publicUrl,
    passkeys: new Passkeys(db, relyingPartyFor(config.publicUrl)),
    approvals: new SqliteApprovalStore(),
    pauses: new SqlitePauseStore(),
    rules,
    statePaths: heelStatePaths(config),
    ruleFiles: {
      paths: rules.paths,
      reload: () => {
        const outcome = rules.reload();
        logRulesOutcome(log, outcome);
        return outcome.ok;
      },
    },
    vapidPublicKey: input.vapidPublicKey,
    learning: config.learning,
    agentPublicUrl: config.agentPublicUrl,
    agentMcpUrl: agentMcpUrl(config.listen.agent, config.agentPublicUrl),
    onAccountConfigured: (accountId) => agentPlane.evictLocalServer(accountId),
    icons: input.icons,
    listedTools: (accountId) => agentPlane.listedTools(accountId),
    upstreamOAuth: upstreamOAuth(upstreamSignIns, vault),
    checkKey: (provider, key) => checkKey(provider, key, fetch),
    background: {
      approvalDecided: (approvalId) => agentPlane.backgroundRunner?.approvalDecided(approvalId),
      list: (ownerIds) => agentPlane.backgroundRunner?.list(orgId, ownerIds) ?? [],
      stop: (id) => agentPlane.backgroundRunner?.stop(id, orgId) ?? false,
      waitsOn: (approvalId) => agentPlane.backgroundRunner?.waitsOn(approvalId) ?? false,
      stopWaitingOn: (approvalId) => agentPlane.backgroundRunner?.stopWaitingOn(approvalId),
    },
    watchFallback: watch,
    providerClients,
    builtInGoogle,
    oidc: teamSignIn(config.oidc, env, now),
    ...(vault !== null && { hiddenLookup: { vault, fetch } }),
    now,
  });
  const server = await listenHttp(humanApp.fetch, config.listen.human);
  closers.push(() => closeHttp(server));
  const human: PlaneState = { state: "listening", url: boundUrl(server) };
  log.info({ url: human.url }, "human plane listening");
  return human;
}
