import type { HeelConfig } from "../config/resolve.ts";
import type { SandboxedKind } from "../definitions/credential-delivery.ts";
import { expiringTokens } from "../gateway/agents.ts";
import type { Logger } from "../log.ts";
import {
  credentialDeliveryWarnings,
  type ExposureFacts,
  exposureWarnings,
  type SandboxedAccount,
} from "../security/exposure.ts";
import { listAgents } from "../store/agents.ts";
import type { HeelDb } from "../store/db.ts";
import { listAccounts } from "../vault/connect.ts";
import { outsideSandboxWarning } from "../vault/outside-sandbox.ts";
import { isCliProvider } from "../vault/providers.ts";

function sandboxedKind(provider: string): SandboxedKind {
  if (isCliProvider(provider)) return "cli";
  return "mcp";
}

/** Accounts whose credential a sandboxed program uses, for `credentialDeliveryWarnings`. */
function sandboxedAccounts(db: HeelDb, orgId: string): SandboxedAccount[] {
  return listAccounts(db, orgId)
    .filter((account) => account.credentialDelivery !== null)
    .map((account) => ({
      alias: account.alias,
      kind: sandboxedKind(account.provider),
      delivery: account.credentialDelivery,
    }));
}

/** At boot: how this install is exposed, credentials sandboxed programs hold, and agent tokens near expiry. */
export function logBootWarnings(
  log: Logger,
  db: HeelDb,
  orgId: string,
  exposure: ExposureFacts,
  now: () => Date,
): void {
  for (const warning of [
    ...exposureWarnings(exposure),
    ...credentialDeliveryWarnings(sandboxedAccounts(db, orgId)),
  ]) {
    if (warning.level === "info") log.info({ code: warning.code }, warning.message);
    else log.warn({ code: warning.code }, warning.message);
  }
  for (const account of listAccounts(db, orgId).filter((a) => a.outsideSandbox)) {
    log.warn(
      { code: "outside_sandbox", account: account.alias },
      outsideSandboxWarning(account.alias),
    );
  }
  for (const token of expiringTokens(listAgents(db, orgId), now())) {
    log.warn(
      { code: "token_expiring", agent: token.name, expiresAt: token.expiresAt.toISOString() },
      tokenExpiryMessage(token.name, token.expiresAt, now()),
    );
  }
}

function tokenExpiryMessage(name: string, expiresAt: Date, now: Date): string {
  const when = expiresAt.toISOString().slice(0, 10);
  if (expiresAt.getTime() <= now.getTime()) {
    return `agent "${name}"'s token expired on ${when}; its calls are refused. Issue a new one: heel agent rotate ${name}`;
  }
  return `agent "${name}"'s token expires on ${when}. Issue a new one before then: heel agent rotate ${name}`;
}

function portOf(url: URL): number {
  if (url.port !== "") return Number(url.port);
  if (url.protocol === "https:") return 443;
  return 80;
}

/**
 * Pure: a `public_url` on this machine whose port isn't the one the approval
 * page listens on. Approval links, passkeys and sign-in callbacks would all
 * point at the wrong port. Behind a proxy or tunnel the ports differ on
 * purpose, so only loopback URLs are checked.
 */
export function publicUrlPortProblem(
  config: Pick<HeelConfig, "publicUrl" | "listen">,
): string | null {
  const url = config.publicUrl;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
  const port = portOf(url);
  if (port === config.listen.human.port || config.listen.human.port === 0) return null;
  return (
    `public_url is ${url.origin}, but the approval page listens on port ${config.listen.human.port}, ` +
    `so approval links and passkey sign-in would go to the wrong port. Set public_url to ` +
    `http://localhost:${config.listen.human.port}, or remove it: unset, it follows listen.human`
  );
}
