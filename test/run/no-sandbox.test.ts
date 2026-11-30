import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, onTestFinished } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import type { AdminRequest } from "../../src/admin/protocol.ts";
import { sandboxWord } from "../../src/cli/commands/account.ts";
import { outsideSandboxLines } from "../../src/cli/commands/status.ts";
import { outsideSandbox } from "../../src/cli/tui-tabs.ts";
import { sandboxLauncher } from "../../src/definitions/mcp/launch.ts";
import type { StdioUpstream } from "../../src/definitions/mcp/settings.ts";
import type { SandboxProbe } from "../../src/runner/index.ts";
import type { SandboxHost } from "../../src/runner/spec.ts";
import { accountSettings, accountsInOrg } from "../../src/store/accounts.ts";

import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { connectionsPage } from "../../src/web/ui/connections.ts";
import { cliPipeline } from "../helpers/cli-pipeline.ts";
import { captureLogger } from "../helpers/log.ts";
import { testStore } from "../helpers/store.ts";
import { ALLOW_GH } from "./run-route-helpers.ts";

const GH = { transport: "cli", command: "gh", bin: "/usr/bin/gh", credentialEnv: null };
const GH_OUTSIDE = { ...GH, egress: ["api.github.com", "github.com"], noSandbox: true };
const LIST = ["gh", "pr", "list", "-R", "acme/web"];
const MAC: SandboxProbe = {
  ok: false,
  code: "unsupported_platform",
  message: "the sandbox needs Linux; this host is darwin",
};
const READY: SandboxProbe = { ok: true, host: {} as never };

function admin(probe: SandboxProbe) {
  const t = testStore();
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  const handle = createAdminHandler({
    db: t.db,
    orgId: t.orgId,
    vault,
    version: "test",
    publicUrl: new URL("https://heel.example.com"),
    sandbox: () => probe,
  });
  const listed = () => handle({ method: "account.list" }) as { ok: true; result: unknown[] };
  return { t, handle, listed };
}

function connectGh(noSandbox: boolean): AdminRequest {
  return {
    method: "account.connect",
    params: {
      provider: "cli",
      alias: "gh-work",
      cli: {
        command: "gh",
        bin: realpathSync("/usr/bin/true"),
        egress: [],
        credentialEnv: null,
        ...(noSandbox && { noSandbox: true }),
      },
      credential: { type: "static", value: "ghp_not_real" },
    },
  };
}

function connectServer(noSandbox: boolean): AdminRequest {
  return {
    method: "account.connect",
    params: {
      provider: "mcp",
      alias: "notes",
      stdio: {
        command: "/usr/bin/true",
        args: [],
        egress: [],
        credentialEnv: null,
        mounts: [],
        ...(noSandbox && { noSandbox: true }),
      },
    },
  };
}

describe("an account runs outside the sandbox only by its owner's choice", () => {
  it.each([
    ["a CLI", connectGh],
    ["a local MCP server", connectServer],
  ])(
    "I-77: connecting %s where the sandbox can't run is refused without --no-sandbox, and the refusal says what it costs",
    (_, request) => {
      const { handle, listed } = admin(MAC);
      expect(handle(request(false))).toMatchObject({
        ok: false,
        error: {
          message: expect.stringMatching(/--no-sandbox.*heel's files, including the vault/),
        },
      });
      expect(listed().result).toEqual([]);
    },
  );

  it.each([
    ["a CLI", connectGh, "gh-work"],
    ["a local MCP server", connectServer, "notes"],
  ])(
    "I-77: with --no-sandbox, %s connects, stores the choice and is listed as outside the sandbox",
    (_, request, alias) => {
      const { t, handle, listed } = admin(MAC);
      expect(handle(request(true))).toMatchObject({ ok: true });
      expect(listed().result).toMatchObject([{ alias, outsideSandbox: true }]);
      const [row] = accountsInOrg(t.db, t.orgId);
      expect(accountSettings(t.db, row?.id ?? "")).toMatchObject({ noSandbox: true });
    },
  );

  it("I-77: connected without --no-sandbox where the sandbox runs, the account never runs outside it", () => {
    const { t, handle, listed } = admin(READY);
    expect(handle(connectGh(false))).toMatchObject({ ok: true });
    expect(listed().result).toMatchObject([{ alias: "gh-work", outsideSandbox: false }]);
    const [row] = accountsInOrg(t.db, t.orgId);
    expect(accountSettings(t.db, row?.id ?? "")).not.toHaveProperty("noSandbox");
  });

  it("I-77: without the sandbox, heel run refuses a sandboxed account and starts nothing outside it", async () => {
    const h = cliPipeline({ owner: ALLOW_GH, sandbox: false });
    const answer = await h.run({ argv: LIST, cwd: h.repo });
    expect(answer).toMatchObject({ status: 503, body: { reason: "sandbox_unavailable" } });
    expect(h.started).toEqual([]);
    expect(h.outside).toEqual([]);
  });

  it("I-77: without the sandbox, a command with no account at all still gets sandbox_unavailable", async () => {
    const h = cliPipeline({ owner: ALLOW_GH, sandbox: false });
    const answer = await h.run({ argv: ["npm", "view", "left-pad"], cwd: h.repo });
    expect(answer).toMatchObject({ status: 503, body: { reason: "sandbox_unavailable" } });
  });

  it("outside the sandbox the program holds its credential, and heel account list and set say env", () => {
    const { handle, listed } = admin(MAC);
    const server = connectServer(true);
    if (server.method !== "account.connect" || server.params.stdio === undefined) throw new Error();
    server.params.stdio = {
      ...server.params.stdio,
      egress: ["api.notes.example"],
      credentialEnv: "NOTES_TOKEN",
      credentialHosts: ["api.notes.example"],
    };
    server.params.credential = { type: "static", value: "notes-not-real" };
    expect(handle(server)).toMatchObject({ ok: true });
    expect(handle(connectGh(true))).toMatchObject({ ok: true });
    expect(listed().result).toMatchObject([
      { alias: "gh-work", credentialDelivery: "env" },
      { alias: "notes", credentialDelivery: "env" },
    ]);
    expect(
      handle({
        method: "account.configure",
        params: { alias: "notes", credentialHosts: ["api.notes.example"], credentialAuth: null },
      }),
    ).toMatchObject({ ok: true, result: { credentialDelivery: "env", rotate: false } });
  });

  it("I-77: where the sandbox runs, a sandboxed account's command runs in it", async () => {
    const h = cliPipeline({ owner: ALLOW_GH });
    expect(await h.run({ argv: LIST, cwd: h.repo })).toMatchObject({ status: 200 });
    expect(h.started).toHaveLength(1);
    expect(h.outside).toEqual([]);
  });

  it.each([
    ["can't run", false],
    ["runs", true],
  ])(
    "I-77: an account connected with --no-sandbox runs outside it, where the sandbox %s",
    async (_, sandbox) => {
      const h = cliPipeline({ owner: ALLOW_GH, sandbox, settings: GH_OUTSIDE });
      expect(await h.run({ argv: LIST, cwd: h.repo })).toMatchObject({
        status: 200,
        body: { status: "ran" },
      });
      expect(h.started).toEqual([]);
      expect(h.outside).toHaveLength(1);
      // The same spec the sandbox would get: the runner swaps the placeholder for the token.
      const spec = h.outside[0];
      expect(spec?.env?.["GH_TOKEN"]).toBe(
        spec?.network?.kind === "egress" && spec.network.inject?.placeholder,
      );
    },
  );

  it("outside the sandbox, rules and hard denies still decide every call", async () => {
    const denied = cliPipeline({
      owner: "rules:\n  - match: { command: gh }\n    then: deny\n",
      sandbox: false,
      settings: GH_OUTSIDE,
    });
    expect(await denied.run({ argv: LIST, cwd: denied.repo })).toMatchObject({ status: 403 });
    const exposed = cliPipeline({ owner: ALLOW_GH, sandbox: false, settings: GH_OUTSIDE });
    expect(await exposed.run({ argv: ["gh", "auth", "token"], cwd: exposed.repo })).toMatchObject({
      status: 403,
      body: { reason: "credential_exposure" },
    });
    expect([...denied.outside, ...exposed.outside]).toEqual([]);
  });

  it("I-77: a local MCP server starts outside the sandbox only when its owner chose that", async () => {
    const home = mkdtempSync(join(tmpdir(), "heel-mcp-home-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const where: string[] = [];
    const fake = async () => {
      const stream = new PassThrough();
      stream.end();
      return {
        stdin: null,
        stdout: stream,
        stderr: stream,
        done: new Promise<never>(() => {}),
        kill() {},
      };
    };
    const launcher = (sandbox: SandboxHost | null) =>
      sandboxLauncher({
        sandbox,
        home,
        log: captureLogger().logger,
        start: async () => {
          where.push("sandbox");
          return fake();
        },
        startUnsandboxed: async () => {
          where.push("outside");
          return fake();
        },
      });
    const server = (noSandbox: boolean): StdioUpstream => ({
      transport: "stdio",
      command: "/usr/bin/true",
      args: [],
      egress: [],
      credentialEnv: null,
      credentialHosts: [],
      credentialAuth: null,
      credentialDelivery: null,
      mounts: [],
      ...(noSandbox && { noSandbox: true }),
    });
    const account = { alias: "notes" } as never;
    await expect(launcher(null)(account, server(false), null)).rejects.toThrow(
      "local MCP servers need the sandbox",
    );
    await launcher({} as SandboxHost)(account, server(false), null);
    await launcher(null)(account, server(true), null);
    expect(where).toEqual(["sandbox", "outside"]);
  });

  it("I-77: heel account list, heel status, heel tui and the Connections page all say it runs outside the sandbox", () => {
    expect(sandboxWord(true)).toBe("runs outside the sandbox");
    const item = { alias: "gh-work", outsideSandbox: true } as never;
    expect(outsideSandbox(item)).toEqual([["  runs outside the sandbox", "amber"]]);
    expect(sandboxWord(false)).toBe("");
    expect(
      outsideSandboxLines([
        { alias: "gh-work", outsideSandbox: true },
        { alias: "gmail", outsideSandbox: false },
      ]),
    ).toEqual(["    gh-work runs outside the sandbox"]);
    const page = (outsideSandbox: boolean) =>
      String(
        connectionsPage({
          rows: [
            {
              alias: "gh-work",
              provider: "cli:gh",
              status: "active",
              signsIn: false,
              setup: null,
              outsideSandbox,
            },
          ],
          outcome: { kind: "none" },
          signInForm: { action: "/connections/sign-in", csrfToken: "t" },
        }),
      );
    expect(page(true)).toMatch(/data-outside-sandbox[^>]*>\s*It runs outside the sandbox/);
    expect(page(false)).not.toContain("outside the sandbox");
  });
});
