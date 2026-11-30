import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { sandboxLauncher } from "../../src/definitions/mcp/launch.ts";
import { mcpPassthrough } from "../../src/definitions/mcp/passthrough.ts";
import type { StdioUpstream } from "../../src/definitions/mcp/settings.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import type { AccountRecord } from "../../src/store/directory.ts";
import { captureLogger } from "../helpers/log.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/mcp/stdio-server.ts", import.meta.url));
const TOKEN = "outside-mcp-token-not-real";

/**
 * A local MCP server its owner connected with `--no-sandbox` (ADR 0011),
 * started by the real launcher on any host: heel speaks MCP over its pipes,
 * and the credential it holds is still scrubbed from what the agent gets.
 */
describe("a local MCP server outside the sandbox", () => {
  it("lists and calls its tools over stdio, with its credential scrubbed", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "heel-outside-mcp-")));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const upstream: StdioUpstream = {
      transport: "stdio",
      command: process.execPath,
      args: [FIXTURE],
      egress: [],
      credentialEnv: "NOTES_TOKEN",
      credentialHosts: [],
      credentialAuth: null,
      credentialDelivery: "env",
      mounts: [],
      noSandbox: true,
    };
    const account: AccountRecord = {
      id: "acc_outside",
      orgId: "org_outside",
      ownerId: "usr_outside",
      ownerName: "owner",
      alias: "local-notes",
      provider: "mcp:local-notes",
      status: "active",
      settings: upstream,
    };
    const { logger } = captureLogger();
    const launch = sandboxLauncher({
      sandbox: null,
      home,
      log: logger,
      start: () => Promise.reject(new Error("never sandboxed here")),
    });
    const pool = new UpstreamPool({
      vault: null,
      log: logger,
      launchStdio: (a, stdio) => launch(a, stdio, async () => TOKEN),
    });
    onTestFinished(() => pool.close());
    const signal = AbortSignal.timeout(30_000);

    expect((await pool.listTools(account, signal)).map((tool) => tool.name)).toContain("echo");
    expect(await pool.callTool(account, "echo", { text: "outside" }, signal)).toMatchObject({
      content: [{ text: "outside" }],
    });
    const result = await mcpPassthrough(account, pool).execute(
      {
        orgId: account.orgId,
        agentId: "agt_outside",
        ownerId: account.ownerId,
        surface: "mcp",
        account: account.alias,
        provider: account.provider,
        tool: "token",
        args: {},
        items: 1,
      },
      signal,
    );
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(JSON.stringify(result)).toContain("[redacted by heel]");
  });
});
