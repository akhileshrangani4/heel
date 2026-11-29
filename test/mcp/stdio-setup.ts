import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { onTestFinished } from "vitest";
import type { StdioProcess } from "../../src/definitions/mcp/sandbox-transport.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import type { SandboxSlots } from "../../src/gateway/sandbox-slots.ts";
import { findAccount } from "../../src/store/directory.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { captureLogger } from "../helpers/log.ts";
import { testStore } from "../helpers/store.ts";

/**
 * The fixture server, connected and pooled the way the sandbox would run it:
 * the setup the stdio tests share.
 */

export const FIXTURE = fileURLToPath(new URL("../fixtures/mcp/stdio-server.ts", import.meta.url));

export const TOKEN = "local-test-token";

export const STDIO = {
  command: process.execPath,
  args: [FIXTURE],
  egress: [],
  credentialEnv: "NOTES_TOKEN",
  credentialHosts: [],
  credentialAuth: null,
  // Most of these tests are about the server, not delivery: it gets the credential itself, by choice.
  credentialDelivery: "env" as const,
  mounts: [FIXTURE],
};

async function credentialValue(credential: (() => Promise<string>) | null): Promise<string | null> {
  if (credential === null) return null;
  return credential();
}

/** Starts the fixture the way the sandbox would, with the credential in its environment. */
async function launchChild(
  _account: unknown,
  _settings: unknown,
  credential: (() => Promise<string>) | null,
): Promise<StdioProcess> {
  const value = await credentialValue(credential);
  const child = spawn(process.execPath, [FIXTURE], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      PATH: process.env["PATH"] ?? "",
      ...(value !== null && { NOTES_TOKEN: value }),
    },
  });
  const done = new Promise((resolve) => child.once("exit", resolve));
  onTestFinished(() => {
    child.kill();
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    done,
    kill: () => child.kill(),
  };
}

export function setUp(options: { launch?: boolean; slots?: SandboxSlots } = {}) {
  const t = testStore();
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  connectAccount(
    t.db,
    vault,
    {
      orgId: t.orgId,
      ownerId: t.ownerId,
      provider: "mcp",
      alias: "local-notes",
      stdio: STDIO,
      credential: { type: "static", value: TOKEN },
    },
    new Date(),
  );
  const log = captureLogger();
  let launches = 0;
  const pool = new UpstreamPool({
    vault,
    log: log.logger,
    ...(options.slots !== undefined && { slots: options.slots }),
    ...(options.launch !== false && {
      launchStdio: (account, settings, credential) => {
        launches++;
        return launchChild(account, settings, credential);
      },
    }),
  });
  onTestFinished(() => pool.close());
  const account = findAccount(t.db, t.orgId, "local-notes");
  if (account === null) throw new Error("no account");
  return { t, pool, account, log: log.output, launches: () => launches };
}

/** A minimal normalized call on the account, for driving the definition directly. */
export function callFor(account: {
  orgId: string;
  ownerId: string;
  alias: string;
  provider: string;
}) {
  return {
    orgId: account.orgId,
    agentId: "agt_test",
    ownerId: account.ownerId,
    surface: "mcp" as const,
    account: account.alias,
    provider: account.provider,
    tool: "",
    args: {},
    items: 1,
  };
}
