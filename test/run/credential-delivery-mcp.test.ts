import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { hidingFor, UNSURE_JUDGE } from "../../src/core/hide.ts";
import { CredentialDeliveryRefused } from "../../src/definitions/credential-delivery.ts";
import { mcpPassthrough } from "../../src/definitions/mcp/passthrough.ts";
import { stdioSandboxSpec, upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { decisionFor } from "../../src/gateway/mcp/results.ts";
import type { Normalized } from "../../src/gateway/pipeline/ports.ts";
import { findAccount } from "../../src/store/directory.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { configureAccount } from "../../src/vault/configure.ts";
import { listAccounts } from "../../src/vault/connect.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { connected } from "../helpers/connect.ts";
import { captureLogger } from "../helpers/log.ts";
import { testStore } from "../helpers/store.ts";
import { TOKEN } from "./credential-delivery-helpers.ts";

function refusalDetail(normalized: Normalized): string {
  if (normalized.ok) return "";
  return normalized.detail ?? "";
}

function callFor(account: { orgId: string; ownerId: string; alias: string; provider: string }) {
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

describe("a local MCP server whose credential would go into its environment, unchosen", () => {
  /** Exactly as `heel connect mcp --command` stored it before delivery was a choice. */
  const LEGACY_STDIO = {
    transport: "stdio",
    command: "/usr/bin/node",
    args: ["server.js"],
    egress: ["api.notes.example"],
    credentialEnv: "NOTES_TOKEN",
    credentialHosts: [],
    credentialAuth: null,
    mounts: [],
  };

  function setUp() {
    const t = testStore();
    const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
    connected(
      t.db,
      vault,
      {
        orgId: t.orgId,
        ownerId: t.ownerId,
        provider: "mcp",
        alias: "notes",
        url: "https://placeholder.example/mcp",
      },
      new Date(),
    );
    const id = findAccount(t.db, t.orgId, "notes")?.id ?? "";
    vault.put(id, { type: "static", value: TOKEN });
    // Rewrite the row to the old stdio shape, as an upgraded install would have it.
    t.db.update(accounts).set({ settings: LEGACY_STDIO }).where(eq(accounts.id, id)).run();
    const account = findAccount(t.db, t.orgId, "notes");
    if (account === null) throw new Error("no account");
    let launches = 0;
    const pool = new UpstreamPool({
      vault,
      log: captureLogger().logger,
      launchStdio: async () => {
        launches++;
        throw new Error("must not start");
      },
    });
    return { t, vault, account, pool, launches: () => launches };
  }

  it("loads, lists as refused, and never starts: its tools aren't listed and a call is refused with the fix", async () => {
    const { t, account, pool, launches } = setUp();
    expect(upstreamSettings(account.settings)).toMatchObject({ credentialDelivery: null });
    expect(listAccounts(t.db, t.orgId)[0]?.credentialDelivery).toBe("refused");
    const definition = mcpPassthrough(account, pool);
    // Not started to list tools: it has none to offer until the operator fixes it.
    expect(await definition.tools?.(AbortSignal.timeout(1_000))).toEqual([]);
    const normalized = await definition.normalize(
      { ...callFor(account), tool: "echo", args: {} },
      { signal: AbortSignal.timeout(1_000), hide: hidingFor([], UNSURE_JUDGE) },
    );
    expect(normalized).toMatchObject({ ok: false, reason: "credential_delivery" });
    const detail = refusalDetail(normalized);
    expect(detail).toContain("its local MCP server's environment");
    expect(detail).toContain("heel account set notes --credential-delivery env");
    expect(launches()).toBe(0);

    // What the agent reads over MCP carries the fix.
    const decision = decisionFor(
      { status: "denied", reason: "credential_delivery", rule: null, detail },
      { account: "notes", tool: "echo", native: false },
    );
    expect(decision.message).toBe(`heel denied echo on notes (credential delivery). ${detail}`);
  });

  it("can't get a sandbox spec either", async () => {
    const { account } = setUp();
    const upstream = upstreamSettings(account.settings);
    if (upstream?.transport !== "stdio") throw new Error("not stdio");
    await expect(
      stdioSandboxSpec(upstream, { workRoot: "/w", credential: async () => TOKEN, alias: "notes" }),
    ).rejects.toThrow(CredentialDeliveryRefused);
  });

  it("works again once the operator names credential hosts, and asks for a rotation", () => {
    const { t, vault } = setUp();
    const configured = configureAccount(t.db, vault, t.orgId, "notes", {
      credentialHosts: ["api.notes.example"],
      credentialAuth: null,
    });
    expect(configured).toMatchObject({
      ok: true,
      configured: { credentialDelivery: "proxy", rotate: true },
    });
  });

  it("or once the operator chooses env delivery, with no rotation asked", () => {
    const { t, vault } = setUp();
    const configured = configureAccount(t.db, vault, t.orgId, "notes", {
      credentialHosts: [],
      credentialAuth: null,
      credentialDelivery: "env",
    });
    expect(configured).toMatchObject({
      ok: true,
      configured: { credentialDelivery: "env", rotate: false },
    });
    expect(upstreamSettings(findAccount(t.db, t.orgId, "notes")?.settings ?? {})).toMatchObject({
      credentialHosts: [],
      credentialAuth: null,
      credentialDelivery: "env",
    });
  });
});
