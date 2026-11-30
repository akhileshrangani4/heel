import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { findAccount } from "../../src/store/directory.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { configureAccount } from "../../src/vault/configure.ts";
import { listAccounts } from "../../src/vault/connect.ts";
import type { ConnectInput } from "../../src/vault/connect-input.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { cliPipeline } from "../helpers/cli-pipeline.ts";
import { connected } from "../helpers/connect.ts";
import { testStore } from "../helpers/store.ts";
import { allowAll, LEGACY_CLI, TOKEN } from "./credential-delivery-helpers.ts";

const BIN = realpathSync(process.execPath);

describe("heel connect cli and heel account set, for credential delivery", () => {
  function connect(
    cli: Partial<NonNullable<ConnectInput["cli"]>>,
    alias = "tool",
    platform: NodeJS.Platform = "linux",
  ) {
    const t = testStore();
    const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
    const run = (more: Partial<NonNullable<ConnectInput["cli"]>>, as = alias) =>
      connected(
        t.db,
        vault,
        {
          platform,
          orgId: t.orgId,
          ownerId: t.ownerId,
          provider: "cli",
          alias: as,
          cli: {
            command: "terraform",
            bin: BIN,
            egress: ["app.terraform.io"],
            credentialEnv: "TF_TOKEN",
            ...cli,
            ...more,
          },
          credential: { type: "static", value: TOKEN },
        },
        new Date(),
      );
    return { t, vault, run };
  }

  it("refuses a CLI with neither credential hosts nor a choice, naming both fixes", () => {
    const { run } = connect({});
    expect(() => run({})).toThrow("connect refused (invalid_settings)");
    expect(() => run({})).toThrow(/--credential-host <host>.*--credential-delivery env/);
  });

  it("on macOS, names only the credential hosts: env delivery is refused there", () => {
    const { run } = connect({}, "tool", "darwin");
    expect(() => run({})).toThrow(/Add --credential-host <host>.*on the wire instead\./);
    expect(() => run({})).not.toThrow(/--credential-delivery env/);
  });

  it("stores credential hosts, bearer by default", () => {
    const { t, run } = connect({ credentialHosts: ["app.terraform.io"] });
    run({});
    expect(findAccount(t.db, t.orgId, "tool")?.settings).toMatchObject({
      credentialEnv: "TF_TOKEN",
      credentialHosts: ["app.terraform.io"],
      credentialAuth: "bearer",
      credentialDelivery: "proxy",
    });
    expect(listAccounts(t.db, t.orgId)[0]?.credentialDelivery).toBe("proxy");
  });

  it("stores the escape hatch, and lists it as env", () => {
    const { t, run } = connect({ credentialDelivery: "env" });
    run({});
    expect(findAccount(t.db, t.orgId, "tool")?.settings).toMatchObject({
      credentialHosts: [],
      credentialDelivery: "env",
    });
    expect(listAccounts(t.db, t.orgId)[0]?.credentialDelivery).toBe("env");
  });

  it("connects npm with only its registry as credential host: no variable needed", () => {
    const { t, run } = connect({
      command: "npm",
      egress: ["registry.npmjs.org"],
      credentialEnv: null,
      credentialHosts: ["registry.npmjs.org"],
    });
    run({});
    expect(findAccount(t.db, t.orgId, "tool")?.settings).toMatchObject({
      command: "npm",
      credentialEnv: null,
      credentialHosts: ["registry.npmjs.org"],
      credentialAuth: "bearer",
    });
  });

  it.each<[string, Partial<NonNullable<ConnectInput["cli"]>>, RegExp]>([
    [
      "env delivery with credential hosts",
      { credentialDelivery: "env", credentialHosts: ["app.terraform.io"] },
      /leave out --credential-host/,
    ],
    ["proxy delivery with no hosts", { credentialDelivery: "proxy" }, /needs --credential-host/],
    [
      "a credential host outside the egress list",
      { credentialHosts: ["evil.example"] },
      /isn't one of the account's --egress hosts/,
    ],
    [
      "a variable the runner sets",
      { credentialEnv: "HTTPS_PROXY", credentialHosts: ["app.terraform.io"] },
      /a variable heel sets itself/,
    ],
    [
      "a variable that loads code",
      { credentialEnv: "NODE_OPTIONS", credentialDelivery: "env" },
      /a variable heel sets itself/,
    ],
    [
      "npm's config variable as the credential variable",
      {
        command: "npm",
        egress: ["registry.npmjs.org"],
        credentialEnv: "NPM_CONFIG_USERCONFIG",
        credentialHosts: ["registry.npmjs.org"],
      },
      /a variable heel sets itself/,
    ],
    [
      "npm with an auth it never sends",
      {
        command: "npm",
        egress: ["registry.npmjs.org"],
        credentialEnv: null,
        credentialHosts: ["registry.npmjs.org"],
        credentialAuth: "basic",
      },
      /bearer token/,
    ],
    [
      "npm with no credential host",
      { command: "npm", egress: ["registry.npmjs.org"], credentialEnv: null },
      /npm needs --credential-host/,
    ],
    [
      "credential hosts on gh, which has its own",
      { command: "gh", credentialEnv: null, credentialHosts: ["api.github.com"] },
      /gh's token always goes through heel's egress proxy/,
    ],
  ])("refuses %s", (_label, cli, message) => {
    const { run } = connect(cli);
    expect(() => run({})).toThrow(message);
  });

  it("heel account set moves a CLI to the proxy, or to env delivery, and refuses both at once", () => {
    const { t, vault, run } = connect({ credentialDelivery: "env" });
    run({});
    expect(
      configureAccount(t.db, vault, t.orgId, "tool", {
        credentialHosts: ["app.terraform.io"],
        credentialAuth: "header:X-Api-Key",
      }),
    ).toMatchObject({ ok: true, configured: { credentialDelivery: "proxy", rotate: true } });
    expect(findAccount(t.db, t.orgId, "tool")?.settings).toMatchObject({
      credentialHosts: ["app.terraform.io"],
      credentialAuth: "header:X-Api-Key",
      credentialDelivery: "proxy",
    });
    expect(
      configureAccount(t.db, vault, t.orgId, "tool", {
        credentialHosts: ["app.terraform.io"],
        credentialAuth: null,
        credentialDelivery: "env",
      }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/leave out --credential-host/) });
    expect(
      configureAccount(t.db, vault, t.orgId, "tool", {
        credentialHosts: [],
        credentialAuth: null,
        credentialDelivery: "env",
      }),
    ).toMatchObject({ ok: true, configured: { credentialDelivery: "env", rotate: false } });
    expect(
      configureAccount(t.db, vault, t.orgId, "tool", {
        platform: "linux",
        credentialHosts: [],
        credentialAuth: null,
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringMatching(
        /at least one --credential-host <host>, or --credential-delivery env/,
      ),
    });
    // macOS refuses env delivery, so heel account set doesn't offer it there (I-78).
    expect(
      configureAccount(t.db, vault, t.orgId, "tool", {
        platform: "darwin",
        credentialHosts: [],
        credentialAuth: null,
      }),
    ).toMatchObject({ ok: false, message: "give at least one --credential-host <host>" });
  });

  it("heel account set refuses an old account whose variable heel sets itself, at once rather than at run time", () => {
    const { t, vault, run } = connect({ credentialDelivery: "env" });
    run({});
    const id = findAccount(t.db, t.orgId, "tool")?.id ?? "";
    const settings = {
      ...findAccount(t.db, t.orgId, "tool")?.settings,
      credentialEnv: "NODE_AUTH_TOKEN",
    };
    t.db.update(accounts).set({ settings }).where(eq(accounts.id, id)).run();
    expect(
      configureAccount(t.db, vault, t.orgId, "tool", {
        credentialHosts: ["app.terraform.io"],
        credentialAuth: null,
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringMatching(/NODE_AUTH_TOKEN is a variable heel sets itself/),
    });
  });

  it("a hand-edited CLI row with no way to deliver its credential is refused before any rule", async () => {
    const h = cliPipeline({
      owner: allowAll("terraform"),
      settings: { ...LEGACY_CLI, credentialEnv: null },
      credential: TOKEN,
    });
    const answer = await h.run({ argv: ["terraform", "plan"], cwd: h.repo });
    expect(answer.body).toMatchObject({ status: "denied", reason: "credential_delivery" });
    expect(h.started).toEqual([]);
  });

  it("heel account set refuses gh, whose token is always at the proxy", () => {
    const { t, vault, run } = connect({ command: "gh", credentialEnv: null });
    run({});
    expect(
      configureAccount(t.db, vault, t.orgId, "tool", {
        credentialHosts: ["api.github.com"],
        credentialAuth: null,
      }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/nothing to set/) });
  });
});
