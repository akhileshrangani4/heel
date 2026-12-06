import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CliIo } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { tempDir } from "../helpers/store.ts";

const TOKEN = "cf-token-never-shown";
const TUNNEL = "f95132f8-88a8-4c6d-a146-b38afe6067cf";
const ZONE = "zone1";
const ACCOUNT = "acct1";

interface Cloud {
  team: string | null;
  idps: unknown[];
  apps: { id: string; name: string; domain?: string; destinations?: { uri: string }[] }[];
  rules: Record<string, unknown>[] | null;
  dns: { id: string; name: string }[];
  calls: string[];
  bodies: Record<string, unknown>[];
}

function cloud(over: Partial<Cloud> = {}): Cloud {
  return {
    team: "you.cloudflareaccess.com",
    idps: [],
    apps: [],
    rules: null,
    dns: [{ id: "d1", name: "heel.example.com" }],
    calls: [],
    bodies: [],
    ...over,
  };
}

function ok(result: unknown): Response {
  return Response.json({ success: true, errors: [], result });
}

function notFound(): Response {
  return Response.json(
    { success: false, errors: [{ code: 10000, message: "not found" }] },
    { status: 404 },
  );
}

function fakeFetch(c: Cloud): NonNullable<CliIo["fetch"]> {
  return async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    const path = url.pathname.replace("/client/v4", "");
    c.calls.push(`${method} ${path}`);
    if (init?.body !== undefined) c.bodies.push(JSON.parse(String(init.body)));
    const access = `/accounts/${ACCOUNT}/access`;
    if (path === "/zones") {
      if (url.searchParams.get("name") !== "example.com") return ok([]);
      return ok([{ id: ZONE, name: "example.com", account: { id: ACCOUNT } }]);
    }
    if (path === `${access}/organizations`) {
      if (c.team === null) return notFound();
      return ok({ auth_domain: c.team });
    }
    if (path === `${access}/identity_providers` && method === "GET") return ok(c.idps);
    if (path === `${access}/identity_providers`) return ok({ id: "idp1" });
    if (path === `${access}/apps` && method === "GET") return ok(c.apps);
    if (path === `${access}/apps`) return ok({ id: "app1" });
    if (path === `${access}/policies`) return ok({ id: "pol1" });
    if (path === `/zones/${ZONE}/rulesets/phases/http_ratelimit/entrypoint`) {
      if (method === "GET" && c.rules === null) return notFound();
      return ok({ rules: c.rules ?? [] });
    }
    if (path === `/zones/${ZONE}/dns_records`) {
      expect(url.searchParams.get("content")).toBe(`${TUNNEL}.cfargotunnel.com`);
      return ok(c.dns);
    }
    if (path.startsWith(`/zones/${ZONE}/dns_records/`)) return ok({ id: path.split("/").at(-1) });
    throw new Error(`no route for ${method} ${path}`);
  };
}

function home(agentHostname: string | null): string {
  const dir = tempDir("heel-harden-");
  writeFileSync(
    join(dir, "heel.yaml"),
    "admin_socket: run/admin.sock\nlisten:\n  agent: 127.0.0.1:0\n  human: 127.0.0.1:0\npublic_url: https://heel.example.com\ntunnel:\n  cloudflare:\n    config: cloudflared.yml\n",
  );
  let agents = "";
  if (agentHostname !== null)
    agents = `  - hostname: ${agentHostname}\n    service: http://127.0.0.1:7300\n`;
  writeFileSync(
    join(dir, "cloudflared.yml"),
    `tunnel: ${TUNNEL}\ncredentials-file: ${dir}/creds.json\ningress:\n  - hostname: heel.example.com\n    service: http://127.0.0.1:7301\n${agents}  - service: http_status:404\n`,
  );
  return dir;
}

async function harden(
  dir: string,
  c: Cloud,
  args: string[] = ["--email", "me@example.com", "--yes"],
) {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    env: { HEEL_HOME: dir },
    stdin: (async function* () {
      yield `${TOKEN}\n`;
    })(),
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
    fetch: fakeFetch(c),
  };
  const code = await main(["harden", ...args], io);
  return { code, stdout, stderr };
}

describe("heel harden", () => {
  it("adds a login, Access for the owner, a rate limit, and removes stale tunnel DNS", async () => {
    const c = cloud({
      dns: [
        { id: "d1", name: "heel.example.com" },
        { id: "d2", name: "heel-agents.example.com" },
      ],
    });
    const out = await harden(home(null), c);
    expect(out.code).toBe(0);
    expect(c.calls).toContain(`POST /accounts/${ACCOUNT}/access/identity_providers`);
    expect(c.calls).toContain(`POST /accounts/${ACCOUNT}/access/apps`);
    expect(c.calls).toContain(`PUT /zones/${ZONE}/rulesets/phases/http_ratelimit/entrypoint`);
    expect(c.calls).toContain(`DELETE /zones/${ZONE}/dns_records/d2`);
    expect(c.calls).not.toContain(`DELETE /zones/${ZONE}/dns_records/d1`);
    expect(c.bodies).toContainEqual(
      expect.objectContaining({
        decision: "allow",
        include: [{ email: { email: "me@example.com" } }],
      }),
    );
    expect(c.bodies).toContainEqual(
      expect.objectContaining({ type: "self_hosted", domain: "heel.example.com" }),
    );
    expect(`${out.stdout}${out.stderr}`).not.toContain(TOKEN);
  });

  it("lets agents' sign-in paths past Access only when there's an agent hostname", async () => {
    const c = cloud({
      dns: [
        { id: "d1", name: "heel.example.com" },
        { id: "d3", name: "heel-agents.example.com" },
      ],
    });
    expect((await harden(home("heel-agents.example.com"), c)).code).toBe(0);
    expect(c.bodies).toContainEqual(expect.objectContaining({ decision: "bypass" }));
    expect(c.calls.filter((call) => call.startsWith("DELETE"))).toEqual([]);
  });

  it("changes nothing on a rerun once everything is there", async () => {
    const c = cloud({
      idps: [{ id: "otp" }],
      apps: [{ id: "a", name: "heel approvals", domain: "heel.example.com" }],
      rules: [{ id: "r", description: "heel: approval page", expression: "x" }],
    });
    const out = await harden(home(null), c);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("already hardened");
    expect(c.calls.filter((call) => !call.startsWith("GET"))).toEqual([]);
  });

  it("counts a rate-limit rule of the owner's own on the approval hostname", async () => {
    const mine = {
      id: "r1",
      description: "my limit",
      expression: '(http.host eq "heel.example.com")',
    };
    const c = cloud({ rules: [mine] });
    const out = await harden(home(null), c);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('Rate limit on heel.example.com ("my limit"');
    expect(c.calls).not.toContain(`PUT /zones/${ZONE}/rulesets/phases/http_ratelimit/entrypoint`);
  });

  it("keeps the zone's other rate-limit rules", async () => {
    const other = {
      id: "r0",
      description: "mine",
      expression: "(true)",
      action: "block",
      ratelimit: {},
      enabled: true,
    };
    const c = cloud({ rules: [other] });
    expect((await harden(home(null), c)).code).toBe(0);
    const put = c.bodies.find((b) => Array.isArray(b["rules"])) as {
      rules: { description?: string }[];
    };
    expect(put.rules.map((r) => r.description)).toEqual(["mine", "heel: approval page"]);
  });

  it("refuses without a Zero Trust team, before changing anything", async () => {
    const c = cloud({ team: null });
    const out = await harden(home(null), c);
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("no Zero Trust team");
    expect(c.calls.filter((call) => !call.startsWith("GET"))).toEqual([]);
  });

  it("needs --email", async () => {
    const out = await harden(home(null), cloud(), ["--yes"]);
    expect(out.code).toBe(64);
    expect(out.stderr).toContain("--email");
  });
});
