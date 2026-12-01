import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import { ADMIN_MAX_REQUEST_BYTES } from "../../src/admin/protocol.ts";
import { authenticateAgent } from "../../src/gateway/agent-tokens.ts";
import { credentials } from "../../src/store/schema/org.ts";
import { captureLogger } from "../helpers/log.ts";
import { call, resultOf, serve } from "./admin-socket.ts";

/** Sends raw bytes and resolves with heel's raw reply. */
function rawExchange(path: string, payload: string | Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect(path, () => socket.write(payload));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("error", reject);
  });
}

describe("admin socket requests", () => {
  it("adds an agent whose token authenticates, and rejects a duplicate name", async () => {
    const { t, path } = await serve();
    const added = resultOf(
      await call(path, { method: "agent.add", params: { name: "inbox-bot" } }),
    );
    expect(added).toMatchObject({ name: "inbox-bot", token: expect.stringMatching(/^heel_/) });
    const { token } = added as { token: string };

    const auth = authenticateAgent(t.db, `Bearer ${token}`);
    expect(auth).toMatchObject({ ok: true, agent: { agentName: "inbox-bot", ownerId: t.ownerId } });

    const again = await call(path, { method: "agent.add", params: { name: "inbox-bot" } });
    expect(again).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("revokes an agent so its token stops authenticating", async () => {
    const { t, path } = await serve();
    const { token } = resultOf(
      await call(path, { method: "agent.add", params: { name: "ci-bot" } }),
    ) as { token: string };
    resultOf(await call(path, { method: "agent.revoke", params: { name: "ci-bot" } }));
    expect(authenticateAgent(t.db, `Bearer ${token}`)).toEqual({
      ok: false,
      code: "revoked",
      message: "the agent token was revoked",
    });

    const missing = await call(path, { method: "agent.revoke", params: { name: "nobody" } });
    expect(missing).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("rejects an unknown owner", async () => {
    const { path } = await serve();
    const response = await call(path, {
      method: "agent.add",
      params: { name: "inbox-bot", owner: "mallory" },
    });
    expect(response).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("answers malformed and oversized requests with bad_request", async () => {
    const { path } = await serve();
    const notJson = JSON.parse(await rawExchange(path, "{nope\n"));
    expect(notJson).toMatchObject({ ok: false, error: { code: "bad_request" } });

    const unknownMethod = JSON.parse(await rawExchange(path, '{"method":"rules.reload"}\n'));
    expect(unknownMethod).toMatchObject({ ok: false, error: { code: "bad_request" } });

    const huge = Buffer.alloc(ADMIN_MAX_REQUEST_BYTES + 1, 0x61);
    const tooLarge = JSON.parse(await rawExchange(path, huge));
    expect(tooLarge).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  it("I-02: a credential sent to heel connect is never logged or echoed", async () => {
    const secret = `ghp_${randomBytes(18).toString("hex")}`;
    const { logger, output } = captureLogger();
    const { t, path } = await serve({ log: logger, vault: true });

    const connected = await call(path, {
      method: "account.connect",
      params: {
        provider: "github",
        alias: "github",
        credential: { type: "static", value: secret },
      },
    });
    expect(resultOf(connected)).toMatchObject({ alias: "github", status: "active" });

    // A malformed request carrying the same value is refused without echoing it.
    const bad = await rawExchange(
      path,
      `${JSON.stringify({ method: "account.connect", params: { alias: 7, credential: { type: "static", value: secret } } })}\n`,
    );
    expect(JSON.parse(bad)).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(bad).not.toContain(secret);

    expect(output()).toContain('"method":"account.connect"');
    expect(output()).not.toContain(secret);
    const stored = t.db.select().from(credentials).all();
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(secret);
  });

  it("refuses to store a credential when the vault is not open", async () => {
    const { t, path } = await serve({ vault: false });
    const response = await call(path, {
      method: "account.connect",
      params: { provider: "github", alias: "github", credential: { type: "static", value: "x" } },
    });
    expect(response).toMatchObject({ ok: false, error: { code: "vault_unavailable" } });
    expect(resultOf(await call(path, { method: "account.list" }))).toEqual([]);
    expect(t.db.select().from(credentials).all()).toEqual([]);
  });

  it("registers an account that signs in, without a credential, as sign_in_needed", async () => {
    const { path } = await serve({ vault: false });
    const connected = resultOf(
      await call(path, {
        method: "account.connect",
        params: { provider: "gmail", alias: "gmail-work" },
      }),
    );
    expect(connected).toMatchObject({ alias: "gmail-work", status: "sign_in_needed" });

    const invalid = await call(path, {
      method: "account.connect",
      params: { provider: "gmail", alias: "Gmail_Work" },
    });
    expect(invalid).toMatchObject({ ok: false, error: { code: "invalid" } });
    const unknown = await call(path, {
      method: "account.connect",
      params: { provider: "myspace", alias: "old" },
    });
    expect(unknown).toMatchObject({ ok: false, error: { code: "invalid" } });
  });

  it("account.configure moves a local server's credential to the proxy, and account.list says so", async () => {
    const { path } = await serve({ vault: false });
    const stdio = {
      command: "/usr/bin/node",
      args: ["server.js"],
      egress: ["api.notes.example"],
      credentialEnv: "NOTES_TOKEN",
      mounts: [],
    };
    // With neither credential hosts nor a choice, the credential would sit in the server's environment.
    const unchosen = await call(path, {
      method: "account.connect",
      params: { provider: "mcp", alias: "notes", stdio },
    });
    expect(unchosen).toMatchObject({
      ok: false,
      error: { code: "invalid", message: expect.stringContaining("--credential-delivery env") },
    });
    resultOf(
      await call(path, {
        method: "account.connect",
        params: { provider: "mcp", alias: "notes", stdio: { ...stdio, credentialDelivery: "env" } },
      }),
    );
    expect(resultOf(await call(path, { method: "account.list" }))).toMatchObject([
      { alias: "notes", credentialDelivery: "env" },
    ]);
    expect(
      resultOf(
        await call(path, {
          method: "account.configure",
          params: {
            alias: "notes",
            credentialHosts: ["api.notes.example"],
            credentialAuth: "bearer",
          },
        }),
      ),
    ).toMatchObject({ alias: "notes", credentialDelivery: "proxy", rotate: true });
    expect(resultOf(await call(path, { method: "account.list" }))).toMatchObject([
      { alias: "notes", credentialDelivery: "proxy" },
    ]);
    const missing = await call(path, {
      method: "account.configure",
      params: { alias: "nope", credentialHosts: ["api.notes.example"], credentialAuth: null },
    });
    expect(missing).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("I-78: on macOS, connecting or setting an account to put its credential in the environment is refused", async () => {
    const { path } = await serve({ vault: false, platform: "darwin" });
    const stdio = {
      command: "/usr/bin/node",
      args: ["server.js"],
      egress: ["api.notes.example"],
      credentialEnv: "NOTES_TOKEN",
      mounts: [],
    };
    const refused = {
      ok: false,
      error: { code: "invalid", message: expect.stringContaining("isn't available on macOS") },
    };
    expect(
      await call(path, {
        method: "account.connect",
        params: { provider: "mcp", alias: "notes", stdio: { ...stdio, credentialDelivery: "env" } },
      }),
    ).toMatchObject(refused);
    const cli = {
      command: "stripe",
      bin: "/usr/local/bin/stripe",
      egress: ["api.stripe.com"],
      credentialEnv: "STRIPE_API_KEY",
      credentialDelivery: "env" as const,
    };
    expect(
      await call(path, { method: "account.connect", params: { provider: "cli", alias: "s", cli } }),
    ).toMatchObject(refused);
    // With credential hosts the credential goes to heel's proxy, which macOS allows.
    resultOf(
      await call(path, {
        method: "account.connect",
        params: {
          provider: "mcp",
          alias: "notes",
          stdio: { ...stdio, credentialHosts: ["api.notes.example"], credentialAuth: "bearer" },
        },
      }),
    );
    expect(
      await call(path, {
        method: "account.configure",
        params: {
          alias: "notes",
          credentialHosts: [],
          credentialAuth: null,
          credentialDelivery: "env",
        },
      }),
    ).toMatchObject(refused);
  });
});
