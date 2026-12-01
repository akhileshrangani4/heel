import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, resolveConfigSource } from "../../src/config/load.ts";
import { home, loaded, useConfigHome, validationIssues, writeConfig } from "./config-home.ts";

useConfigHome();

describe("oidc and audit sections", () => {
  const load = () => loadConfig(resolveConfigSource({ HEEL_HOME: home }));

  it("is single-user with no SIEM sink by default", () => {
    const config = loaded(load());
    expect(config.oidc).toBeNull();
    expect(config.audit.siem).toBeNull();
  });

  it("resolves oidc: defaults, the callback URI and the secret file path", () => {
    writeConfig(
      [
        "public_url: https://heel.example.com",
        "oidc:",
        "  issuer: https://idp.example.com/realms/acme",
        "  client_id: heel",
        "  client_secret_file: oidc-secret",
        "  roles:",
        "    admin: [heel-admins]",
      ].join("\n"),
    );
    const oidc = loaded(load()).oidc;
    expect(oidc?.issuer.href).toBe("https://idp.example.com/realms/acme");
    expect(oidc?.redirectUri.href).toBe("https://heel.example.com/auth/oidc/callback");
    expect(oidc?.clientSecretFile).toBe(join(home, "oidc-secret"));
    expect(oidc?.scopes).toEqual(["openid", "profile", "email"]);
    expect(oidc?.groupsClaim).toBe("groups");
    expect(oidc?.roles).toEqual({ admin: ["heel-admins"], member: [] });
  });

  it.each([
    [
      "an http issuer off loopback",
      "  issuer: http://idp.example.com\n  client_id: heel\n  roles: { admin: [a] }",
    ],
    [
      "no admin group",
      "  issuer: https://idp.example.com\n  client_id: heel\n  roles: { admin: [] }",
    ],
    [
      "scopes without openid",
      "  issuer: https://idp.example.com\n  client_id: heel\n  scopes: [profile]\n  roles: { admin: [a] }",
    ],
    [
      "an unknown key",
      "  issuer: https://idp.example.com\n  client_id: heel\n  client_secret: inline\n  roles: { admin: [a] }",
    ],
  ])("rejects oidc: with %s", (_label, body) => {
    writeConfig(`oidc:\n${body}\n`);
    const issues = validationIssues(load);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]?.path).toMatch(/^oidc/);
  });

  it("resolves audit.siem: defaults and converts units", () => {
    writeConfig(
      [
        "audit:",
        "  siem:",
        "    url: https://siem.example.com/ingest",
        "    auth:",
        "      token_file: siem-token",
        "    backlog_alert:",
        "      minutes: 2",
      ].join("\n"),
    );
    expect(loaded(load()).audit.siem).toEqual({
      url: new URL("https://siem.example.com/ingest"),
      auth: { header: "Authorization", scheme: "Bearer", tokenFile: join(home, "siem-token") },
      batchSize: 500,
      intervalMs: 5_000,
      timeoutMs: 10_000,
      backlogAlert: { rows: 10_000, ageMs: 120_000 },
    });
  });

  it("rejects a plain-http SIEM endpoint off loopback", () => {
    writeConfig("audit:\n  siem:\n    url: http://siem.example.com/ingest\n");
    expect(validationIssues(load)[0]?.message).toMatch(/https/);
  });

  it("turns on web push alone by default, keyed in HEEL_HOME, with heel's site as contact on localhost", () => {
    const config = loaded(load());
    expect(config.publicUrl.origin).toBe("http://localhost:7301");
    expect(config.notify).toEqual({
      webPush: { keyFile: join(home, "vapid.json"), subject: "https://useheel.dev" },
      email: null,
      slack: null,
    });
  });

  it("uses an https public URL as the web push contact", () => {
    writeConfig("public_url: https://heel.example.com\n");
    expect(loaded(load()).notify.webPush.subject).toBe("https://heel.example.com");
  });

  it("resolves notify.email and notify.slack with their secret files", () => {
    writeConfig(
      [
        "notify:",
        "  web_push:",
        "    subject: mailto:ops@example.com",
        "  email:",
        "    host: smtp.example.com",
        "    username: heel",
        "    password_file: smtp-password",
        '    from: "heel <heel@example.com>"',
        "  slack:",
        "    token_file: slack-token",
      ].join("\n"),
    );
    expect(loaded(load()).notify).toEqual({
      webPush: { keyFile: join(home, "vapid.json"), subject: "mailto:ops@example.com" },
      email: {
        host: "smtp.example.com",
        port: 587,
        tls: false,
        username: "heel",
        passwordFile: join(home, "smtp-password"),
        from: "heel <heel@example.com>",
      },
      slack: { tokenFile: join(home, "slack-token") },
    });
  });

  it("turns OAuth for connectors on only with an https agent_public_url", () => {
    expect(loaded(load()).agentPublicUrl).toBeNull();
    writeConfig("agent_public_url: https://agents.example.com/\n");
    expect(loaded(load()).agentPublicUrl).toEqual(new URL("https://agents.example.com/"));
    writeConfig("agent_public_url: http://agents.example.com/\n");
    expect(validationIssues(load)[0]?.message).toMatch(/https/);
  });

  it("rejects a web push contact that isn't mailto: or https:", () => {
    writeConfig("notify:\n  web_push:\n    subject: ops@example.com\n");
    expect(validationIssues(load)[0]?.message).toMatch(/mailto/);
  });
});
