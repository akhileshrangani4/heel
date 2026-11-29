import { spawn } from "node:child_process";
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { type StdioLauncher, UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { credentialDeliveryWarnings } from "../../src/security/exposure.ts";
import { findAccount } from "../../src/store/directory.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { listAccounts } from "../../src/vault/connect.ts";
import { connected } from "../helpers/connect.ts";
import { captureLogger } from "../helpers/log.ts";
import { FIXTURE, setUp } from "./credential-hosts-setup.ts";

/**
 * Credential hosts for local MCP servers: a paused account's credential stays
 * out of reach, and heel reports where each account's credential goes.
 */

describe("pauses", () => {
  it("a pooled server's credential getter refuses while its account is paused, between calls too", async () => {
    const { t, vault, connect } = setUp();
    connect("notes", { credentialHosts: ["api.notes.example"] });
    let paused = false;
    let getter: (() => Promise<string>) | null = null;
    const launch: StdioLauncher = async (_account, _upstream, credential) => {
      getter = credential;
      const child = spawn(process.execPath, [FIXTURE], { stdio: ["pipe", "pipe", "pipe"] });
      onTestFinished(() => {
        child.kill();
      });
      return {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        done: new Promise((resolve) => child.once("exit", resolve)),
        kill: () => child.kill(),
      };
    };
    const pool = new UpstreamPool({
      vault,
      log: captureLogger().logger,
      launchStdio: launch,
      paused: () => paused,
    });
    onTestFinished(() => pool.close());
    const account = findAccount(t.db, t.orgId, "notes");
    if (account === null) throw new Error("no account");
    await pool.listTools(account, AbortSignal.timeout(10_000));
    const current = getter as (() => Promise<string>) | null;
    if (current === null) throw new Error("no credential getter");
    expect(await current()).toBe("notes-token-0123");
    paused = true;
    await expect(current()).rejects.toThrow(/paused/);
    paused = false;
    expect(await current()).toBe("notes-token-0123");
  });
});

describe("credential delivery in account list and startup warnings", () => {
  it("marks gh and accounts with credential hosts as proxy, chosen env as env, unchosen env as refused, the rest null", () => {
    const { t, connect, legacy } = setUp();
    connect("migrated", { credentialHosts: ["api.notes.example"] });
    connect("chosen", { credentialDelivery: "env" });
    legacy("legacy");
    connected(
      t.db,
      null,
      { orgId: t.orgId, ownerId: t.ownerId, provider: "gmail", alias: "mail" },
      new Date(),
    );
    // CLI accounts, as connect stored them before delivery was a choice (connect itself checks the binary exists).
    for (const [alias, settings] of [
      [
        "gh",
        {
          transport: "cli",
          command: "gh",
          bin: "/usr/bin/gh",
          egress: ["api.github.com"],
          credentialEnv: null,
        },
      ],
      [
        "npm",
        {
          transport: "cli",
          command: "npm",
          bin: "/usr/bin/npm",
          egress: [],
          credentialEnv: "NPM_TOKEN",
        },
      ],
    ] as const) {
      connected(
        t.db,
        null,
        { orgId: t.orgId, ownerId: t.ownerId, provider: "gmail", alias },
        new Date(),
      );
      t.db
        .update(accounts)
        .set({ provider: `cli:${alias}`, settings })
        .where(eq(accounts.alias, alias))
        .run();
    }
    const delivery = Object.fromEntries(
      listAccounts(t.db, t.orgId).map((a) => [a.alias, a.credentialDelivery]),
    );
    expect(delivery).toEqual({
      chosen: "env",
      gh: "proxy",
      legacy: "refused",
      mail: null,
      migrated: "proxy",
      npm: "refused",
    });
  });

  it("warns once per account whose program holds the credential, or whose calls are refused, with the fix", () => {
    const warnings = credentialDeliveryWarnings([
      { alias: "chosen", kind: "mcp", delivery: "env" },
      { alias: "npm", kind: "cli", delivery: "refused" },
      { alias: "migrated", kind: "mcp", delivery: "proxy" },
      { alias: "mail", kind: "mcp", delivery: null },
    ]);
    expect(warnings.map((w) => w.code)).toEqual([
      "credential_in_sandbox",
      "credential_delivery_refused",
    ]);
    expect(warnings[0]?.message).toContain("heel account set chosen --credential-host");
    expect(warnings[0]?.message).toContain("(--credential-delivery env)");
    expect(warnings[1]?.message).toContain("its calls are refused");
    expect(warnings[1]?.message).toContain(
      "heel account set npm --credential-host <host> --credential-auth bearer|basic|header:<Name>",
    );
    expect(warnings[1]?.message).toContain("heel account set npm --credential-delivery env");
  });
});
