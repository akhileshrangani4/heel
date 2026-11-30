import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hidingFor, UNSURE_JUDGE } from "../../src/core/hide.ts";
import { mcpPassthrough } from "../../src/definitions/mcp/passthrough.ts";
import { stdioSandboxSpec } from "../../src/definitions/mcp/settings.ts";
import { MAX_WALL_TIME_MS } from "../../src/runner/spec.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { connected } from "../helpers/connect.ts";
import { testStore } from "../helpers/store.ts";
import { callFor, FIXTURE, STDIO, setUp, TOKEN } from "./stdio-setup.ts";

/**
 * Local (stdio) MCP servers (D5b): the settings heel refuses, and the sandbox
 * each server runs in.
 */

describe("local MCP servers", () => {
  it("denies calls when the host can't run the sandbox", async () => {
    const { pool, account } = setUp({ launch: false });
    const normalized = await mcpPassthrough(account, pool, "linux").normalize(
      { ...callFor(account), tool: "echo", args: {} },
      { signal: AbortSignal.timeout(10_000), hide: hidingFor([], UNSURE_JUDGE) },
    );
    expect(normalized).toEqual({ ok: false, reason: "lookup_unavailable" });
  });

  it.each([
    ["a relative command", { ...STDIO, command: "node" }, /absolute/],
    ["a relative mount", { ...STDIO, mounts: ["fixtures"] }, /absolute/],
    ["a bad egress entry", { ...STDIO, egress: ["not a host"] }, /.+/],
    ["a credential with no variable for it", { ...STDIO, credentialEnv: null }, /credential-env/],
  ])("refuses %s", (_label, stdio, message) => {
    const t = testStore();
    const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
    const connect = () =>
      connected(
        t.db,
        vault,
        {
          orgId: t.orgId,
          ownerId: t.ownerId,
          provider: "mcp",
          alias: "bad",
          stdio,
          credential: { type: "static", value: TOKEN },
        },
        new Date(),
      );
    expect(connect).toThrow("connect refused (invalid_settings)");
    expect(connect).toThrow(message);
  });

  it("runs long-lived with no output cap, in its own work root, with only its egress hosts", async () => {
    const spec = await stdioSandboxSpec(
      { transport: "stdio", ...STDIO, egress: ["api.notes.example"] },
      {
        workRoot: "/srv/heel/mcp/local-notes",
        credential: async () => TOKEN,
        alias: "notes",
        platform: "linux",
      },
    );
    expect(spec).toMatchObject({
      binary: process.execPath,
      workRoot: "/srv/heel/mcp/local-notes",
      cwd: "/srv/heel/mcp/local-notes",
      stdin: "pipe",
      secretEnv: { NOTES_TOKEN: TOKEN },
      readOnlyPaths: [FIXTURE],
      network: { kind: "egress", allow: ["api.notes.example"] },
      limits: { wallTimeMs: MAX_WALL_TIME_MS, maxOutputBytes: Number.MAX_SAFE_INTEGER },
    });
    expect(
      (
        await stdioSandboxSpec(
          { transport: "stdio", ...STDIO },
          { workRoot: "/w", credential: null, alias: "notes" },
        )
      ).network,
    ).toEqual({ kind: "none" });
  });

  it("with credential hosts, gives the server a placeholder and its proxy a way to read the credential", async () => {
    let reads = 0;
    const credential = async () => {
      reads++;
      return TOKEN;
    };
    const spec = await stdioSandboxSpec(
      {
        transport: "stdio",
        ...STDIO,
        egress: ["api.notes.example", "cdn.notes.example"],
        credentialHosts: ["api.notes.example"],
        credentialAuth: "header:X-Notes-Key",
      },
      { workRoot: "/w", credential, alias: "notes" },
    );
    expect(spec.secretEnv).toBeUndefined();
    const placeholder = spec.env?.["NOTES_TOKEN"];
    expect(placeholder).toMatch(/^heel-placeholder-[0-9a-f]+$/);
    expect(spec.network).toMatchObject({
      kind: "egress",
      allow: ["api.notes.example", "cdn.notes.example"],
      inject: {
        hosts: ["api.notes.example"],
        auth: { type: "header", name: "x-notes-key" },
        placeholder,
      },
    });
    // Nothing read it while building the spec; only the proxy will, per request.
    expect(reads).toBe(0);
    expect(JSON.stringify(spec)).not.toContain(TOKEN);
  });

  it("I-78: on macOS a server set to env delivery is refused before its credential is read", async () => {
    const { pool, account } = setUp({ launch: false });
    const normalized = await mcpPassthrough(account, pool, "darwin").normalize(
      { ...callFor(account), tool: "echo", args: {} },
      { signal: AbortSignal.timeout(10_000), hide: hidingFor([], UNSURE_JUDGE) },
    );
    expect(normalized).toMatchObject({ ok: false, reason: "credential_delivery" });
    let read = false;
    await expect(
      stdioSandboxSpec(
        { transport: "stdio", ...STDIO },
        {
          workRoot: "/w",
          credential: async () => {
            read = true;
            return TOKEN;
          },
          alias: "notes",
          platform: "darwin",
        },
      ),
    ).rejects.toThrow(/on macOS any program of heel's user/);
    expect(read).toBe(false);
  });
});
