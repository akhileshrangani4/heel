/**
 * Every path that holds heel's own state: its home, and each file heel.yaml
 * may put somewhere else with an absolute path (the database, the master key,
 * each secret file, the admin socket and its key). No sandbox may read any of them, and
 * no agent may work in one.
 */
import type { HeelConfig } from "./resolve.ts";

/** SQLite's files beside the database, which hold its recent writes. */
const DATABASE_SIDECARS = ["-wal", "-shm", "-journal"];

/** Pure: heel's state paths, deduplicated, home first. */
export function heelStatePaths(config: HeelConfig): string[] {
  const { oidc, drafting, audit, notify, tunnel, providers } = config;
  const paths: (string | null | undefined)[] = [
    config.home,
    config.configFile,
    config.databasePath,
    ...DATABASE_SIDECARS.map((suffix) => `${config.databasePath}${suffix}`),
    config.vault.keyFile,
    config.adminSocketPath,
    config.adminKeyFile,
    oidc?.clientSecretFile,
    drafting?.apiKeyFile,
    ...config.adapters.approval.map((adapter) => adapter.apiKeyFile),
    audit.siem?.auth?.tokenFile,
    notify.webPush.keyFile,
    notify.email?.passwordFile,
    notify.slack?.tokenFile,
    tunnel.cloudflare?.config,
    providers.google?.clientSecretFile,
    providers.microsoft?.clientSecretFile,
  ];
  return [...new Set(paths.filter((path): path is string => typeof path === "string"))];
}
