import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { matchOperation, parseOpenApi } from "../../src/definitions/http/openapi.ts";
import { overridesHost, proxiedPath } from "../../src/gateway/http-proxy.ts";
import { approvals } from "../../src/store/schema/approvals.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { ConnectError } from "../../src/vault/connect-error.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { testStore } from "../helpers/store.ts";
import { ALLOW_TICKETS, OPENAPI, setUp, TOKEN } from "./proxy-setup.ts";

/** The HTTP proxy (D7a) through the real pipeline, against a fake upstream API. */

describe("OpenAPI", () => {
  it("reads operations and matches literal paths over templates", () => {
    const parsed = parseOpenApi(OPENAPI);
    if (!parsed.ok) throw new Error(parsed.message);
    const ops = parsed.operations;
    expect(matchOperation(ops, "GET", "/tickets/mine")?.operationId).toBe("myTickets");
    expect(matchOperation(ops, "DELETE", "/tickets/42")?.template).toBe("/tickets/{id}");
    expect(matchOperation(ops, "GET", "/nope")).toBeNull();
  });
});

describe("the proxy's path checks", () => {
  it.each([
    ["an encoded slash", "/http/tickets/a%2Fb"],
    ["a dot-dot segment", "/http/tickets/a/../b"],
    ["an encoded dot-dot", "/http/tickets/a/%2e%2e/b"],
    ["a backslash", "/http/tickets/a%5Cb"],
    ["a scheme-relative path", "/http/tickets//evil.example/x"],
  ])("refuses %s", (_, path) => {
    expect(proxiedPath(path)).toMatchObject({ status: 400 });
  });
});

describe("the HTTP proxy", () => {
  it("forwards an allowed call with heel's credential, never the agent's headers", async () => {
    const { request, seen } = setUp(ALLOW_TICKETS);
    const response = await request("/http/tickets/tickets?team=ops", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "agent=1", "x-api-key": "agent-key" },
      body: JSON.stringify({ title: "Broken" }),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("heel-decision")).toBe("allow");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toContain("[redacted by heel]");
    expect(seen[0]).toMatchObject({
      url: "https://api.example.com/v1/tickets?team=ops",
      method: "POST",
      body: JSON.stringify({ title: "Broken" }),
    });
    expect(seen[0]?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers["cookie"]).toBeUndefined();
    expect(seen[0]?.headers["x-api-key"]).toBeUndefined();
  });

  it("I-20: kind read only for operations the file marks read", async () => {
    const { request, seen } = setUp(`rules:
  - match: { kind: read }
    then: allow
`);
    expect((await request("/http/tickets/tickets/mine")).status).toBe(201);
    // No x-heel-kind on this path: default deny.
    expect((await request("/http/tickets/other")).status).toBe(403);
    expect(seen).toHaveLength(1);
  });

  it("answers 202 for an ask, 403 for a deny, and sends nothing upstream", async () => {
    const { request, seen } = setUp(ALLOW_TICKETS);
    const asked = await request("/http/tickets/tickets/42", { method: "DELETE" });
    expect(asked.status).toBe(202);
    expect(await asked.json()).toMatchObject({
      status: "pending",
      check: expect.stringMatching(/^\/approvals\//),
    });
    const denied = await request("/http/tickets/admin", { method: "POST" });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ status: "denied", reason: "no_rule_matched" });
    expect(seen).toEqual([]);
  });

  it("shows the agent's Heel-Reason to the approver, and never sends it upstream", async () => {
    const { request, seen, t } = setUp(ALLOW_TICKETS);
    const asked = await request("/http/tickets/tickets/42", {
      method: "DELETE",
      headers: { "heel-reason": "  Removing a duplicate ticket  " },
    });
    expect(asked.status).toBe(202);
    const [row] = t.db.select().from(approvals).all();
    expect(row?.reason).toBe("Removing a duplicate ticket");
    expect(JSON.stringify(row?.call)).not.toContain("duplicate");

    const created = await request("/http/tickets/tickets", {
      method: "POST",
      headers: { "content-type": "application/json", "heel-reason": "Filing the bug" },
      body: "{}",
    });
    expect(created.status).toBe(201);
    expect(JSON.stringify(seen)).not.toContain("Filing the bug");
  });

  it("rules see the method, path template, query and parsed body", async () => {
    const { request } = setUp(`rules:
  - match: { method: POST, path: /tickets, query.team: ops, body.title: Broken }
    then: allow
`);
    const ok = await request("/http/tickets/tickets?team=ops", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Broken" }),
    });
    expect(ok.status).toBe(201);
    const other = await request("/http/tickets/tickets?team=sales", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Broken" }),
    });
    expect(other.status).toBe(403);
  });

  it("refuses an HTTP account reached from another surface", async () => {
    const h = setUp(ALLOW_TICKETS);
    const result = await h.pipeline.run({
      agent: h.agent,
      surface: "mcp",
      account: "tickets",
      tool: "GET /tickets",
      args: { method: "GET", path: "/tickets", query: {} },
    });
    expect(result).toMatchObject({ status: "denied", reason: "unsupported" });
    expect(h.seen).toEqual([]);
  });

  it("never follows a redirect", async () => {
    const { request, seen } = setUp(`rules:
  - match: { method: GET }
    then: allow
`);
    const response = await request("/http/tickets/redirect");
    expect(response.status).toBe(302);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(seen).toHaveLength(1);
  });

  it("refuses an unknown account, and a host override", async () => {
    const { request } = setUp(ALLOW_TICKETS);
    expect((await request("/http/nope/tickets")).status).toBe(404);
    expect(
      (await request("/http/tickets/tickets", { headers: { "x-forwarded-host": "evil" } })).status,
    ).toBe(400);
  });

  it("accepts the forwarded headers a proxy in front of heel adds for the same host (2.7)", () => {
    // tailscale serve adds X-Forwarded-Host naming the host the request came to.
    expect(overridesHost("heel-box.ts.net:8443", "heel-box.ts.net:8443", undefined)).toBe(false);
    expect(overridesHost("heel-box.ts.net:8443", "evil.example", undefined)).toBe(true);
    expect(overridesHost("heel-box.ts.net:8443", "heel-box.ts.net:8443, evil", undefined)).toBe(
      true,
    );
    expect(overridesHost("a.example", undefined, 'for=1.2.3.4;host="a.example";proto=https')).toBe(
      false,
    );
    expect(overridesHost("a.example", undefined, "for=1.2.3.4;host=b.example")).toBe(true);
    expect(overridesHost("a.example", undefined, "for=1.2.3.4;proto=https")).toBe(false);
    expect(overridesHost(undefined, "a.example", undefined)).toBe(true);
  });
});

describe("connecting an HTTP account", () => {
  it("needs https, a valid auth spec, an OpenAPI 3 file and a credential", () => {
    const t = testStore();
    const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
    const base = {
      orgId: t.orgId,
      ownerId: t.ownerId,
      provider: "http",
      credential: { type: "static" as const, value: "x" },
    };
    for (const [alias, http] of [
      ["a", { baseUrl: "http://api.example.com", auth: "bearer", openapi: OPENAPI }],
      ["b", { baseUrl: "https://api.example.com", auth: "token", openapi: OPENAPI }],
      ["c", { baseUrl: "https://api.example.com", auth: "bearer", openapi: "swagger: '2.0'" }],
    ] as const) {
      expect(() => connectAccount(t.db, vault, { ...base, alias, http }, new Date())).toThrow(
        ConnectError,
      );
    }
  });
});
