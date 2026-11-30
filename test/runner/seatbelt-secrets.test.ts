import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SIEM_TOKEN_ENV } from "../../src/audit/siem.ts";
import { DRAFTING_API_KEY_ENV } from "../../src/cli/commands/rules.ts";
import { heelStatePaths } from "../../src/config/state-paths.ts";
import { envDeliveryRefusedOn } from "../../src/definitions/credential-delivery.ts";
import { GOOGLE_CLIENT_SECRET_ENV } from "../../src/definitions/google/oauth.ts";
import { MICROSOFT_CLIENT_SECRET_ENV } from "../../src/definitions/microsoft/oauth.ts";
import { escapeVerdict } from "../../src/runner/seatbelt-escape.ts";
import { nodeLibraries } from "../../src/runner/seatbelt-libraries.ts";
import { SECRET_ENV, secretEnvFailure, secretEnvSet } from "../../src/runner/secret-env.ts";
import { TYPESAFE_API_KEY_ENV } from "../../src/serve/clients.ts";
import { OIDC_CLIENT_SECRET_ENV } from "../../src/teams/oidc.ts";
import { MASTER_KEY_ENV } from "../../src/vault/key.ts";
import { configIn } from "../helpers/serve.ts";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "heel-seatbelt-secrets-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("secretEnvFailure", () => {
  it("I-78: on macOS a secret in heel's own environment keeps the sandbox off, naming the file setting", () => {
    const failure = secretEnvFailure({ HEEL_MASTER_KEY: "k", HEEL_HOME: "/h" });
    expect(failure).toMatchObject({ ok: false, code: "secret_in_environment" });
    expect(failure?.message).toContain("HEEL_MASTER_KEY (use vault.key_file)");
    expect(failure?.message).not.toContain("HEEL_HOME");
    expect(secretEnvFailure({ HEEL_HOME: "/h", HEEL_MASTER_KEY: "" })).toBeUndefined();
  });

  it("I-78: knows every secret heel reads from its environment", () => {
    const read = [
      MASTER_KEY_ENV,
      DRAFTING_API_KEY_ENV,
      TYPESAFE_API_KEY_ENV,
      OIDC_CLIENT_SECRET_ENV,
      GOOGLE_CLIENT_SECRET_ENV,
      MICROSOFT_CLIENT_SECRET_ENV,
      SIEM_TOKEN_ENV,
      "HEEL_SMTP_PASSWORD",
      "HEEL_SLACK_TOKEN",
    ];
    expect(Object.keys(SECRET_ENV).sort()).toEqual([...read].sort());
    const all = Object.fromEntries(read.map((name) => [name, "x"]));
    expect(secretEnvSet(all)).toEqual(Object.keys(SECRET_ENV));
  });

  it("I-78: refuses env delivery on macOS only", () => {
    expect(envDeliveryRefusedOn("darwin")).toBe(true);
    expect(envDeliveryRefusedOn("linux")).toBe(false);
  });
});

describe("escapeVerdict", () => {
  it("I-79: fails the probe when anything from inside the sandbox reached the trial listener", () => {
    expect(escapeVerdict("a direct connection", 0)).toBeUndefined();
    expect(escapeVerdict("a certificate check (trustd)", 1)).toMatchObject({
      ok: false,
      code: "sandbox_not_enforced",
      message: expect.stringContaining("trustd"),
    });
  });
});

describe("heelStatePaths", () => {
  it("I-77: lists the home and every file heel.yaml can put elsewhere", () => {
    const config = configIn("/Users/me/.heel", {
      database: "/srv/db/heel.db",
      vault: { key_file: "/srv/keys/master.key" },
      drafting: {
        base_url: "https://api.example.com/v1",
        model: "m",
        api_key_file: "/srv/keys/drafting",
      },
      notify: { slack: { token_file: "/srv/keys/slack" } },
      providers: { google: { client_id: "id", client_secret_file: "/srv/keys/google" } },
    });
    const paths = heelStatePaths(config);
    expect(paths[0]).toBe("/Users/me/.heel");
    expect(paths).toEqual(
      expect.arrayContaining([
        "/srv/db/heel.db",
        "/srv/db/heel.db-wal",
        "/srv/db/heel.db-shm",
        "/srv/keys/master.key",
        "/srv/keys/drafting",
        "/srv/keys/slack",
        "/srv/keys/google",
      ]),
    );
    expect(new Set(paths).size).toBe(paths.length);
  });
});

describe("nodeLibraries", () => {
  function nodeAt(...parts: string[]): string {
    const path = join(scratch, ...parts);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "");
    return path;
  }

  it("grants a Node install's bin and lib/node_modules, never its prefix or etc", () => {
    const node = nodeAt("install", "bin", "node");
    mkdirSync(join(scratch, "install", "lib", "node_modules"), { recursive: true });
    mkdirSync(join(scratch, "install", "etc"), { recursive: true });
    expect(nodeLibraries(node)).toEqual([
      join(scratch, "install", "bin"),
      join(scratch, "install", "lib", "node_modules"),
    ]);
  });

  it("grants nothing beside a Node that isn't in a bin directory", () => {
    expect(nodeLibraries(nodeAt("tools", "node"))).toEqual([]);
  });
});
