import { describe, expect, it } from "vitest";
import { renderStatus } from "../../src/cli/commands/status.ts";
import { paint } from "../../src/cli/style.ts";
import { checkTunnel } from "../../src/cli/tunnel-check.ts";

/**
 * #384: heel status asks the tunnel's hostnames what they answer, since DNS
 * can't say (a wildcard record resolves every name).
 */

type Answer = () => Response | Error;

const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** What heel's agent plane says without a token (require-agent.ts). */
const HEEL_401: Answer = () =>
  json(401, {
    status: "denied",
    reason: "token_refused",
    message: "heel didn't accept this agent token",
  });
/** What it says once agent_public_url is gone but the old tunnel still routes the name (allowed-hosts.ts). */
const HEEL_403: Answer = () => json(403, { status: "denied", reason: "unknown_host", rule: null });
const TUNNEL_404: Answer = () => new Response("", { status: 404 });
const CLOUDFLARE_530: Answer = () => new Response("<html>error code: 1016</html>", { status: 530 });
const ACCESS: Answer = () =>
  new Response(null, {
    status: 302,
    headers: { location: "https://me.cloudflareaccess.com/cdn-cgi/access/login/heel.example.com" },
  });
const PAGE: Answer = () => new Response(null, { status: 302, headers: { location: "/login" } });
// The errors Node's fetch throws.
const fetchFailed = (code: string) =>
  Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error(`getaddrinfo ${code}`), { code }),
  });
const NO_NAME: Answer = () => fetchFailed("ENOTFOUND");
const RESET: Answer = () => fetchFailed("ECONNRESET");
const TIMEOUT: Answer = () =>
  new DOMException("The operation was aborted due to timeout", "TimeoutError");

function fakeFetch(answers: Record<string, Answer>) {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const fetchFn = async (input: string | URL, init?: RequestInit) => {
    asked.push({ url: String(input), init });
    const answer = answers[new URL(String(input)).host]?.() ?? new Error("unexpected host");
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { fetchFn, asked };
}

const LISTEN = {
  agent: { host: "127.0.0.1", port: 7300 },
  human: { host: "127.0.0.1", port: 7301 },
};
/** heel.yaml's agent_public_url, for a setup where agents on other machines connect. */
const AGENT_URL = new URL("https://heel-agents.example.com");
const check = (
  agents: Answer,
  options: { agentPublicUrl?: URL | null; approvals?: Answer } = {},
) => {
  const { fetchFn, asked } = fakeFetch({
    "heel.example.com": options.approvals ?? ACCESS,
    "heel-agents.example.com": agents,
  });
  const config = {
    publicUrl: new URL("https://heel.example.com"),
    agentPublicUrl: options.agentPublicUrl ?? null,
    listen: LISTEN,
  };
  return { status: checkTunnel(config, fetchFn), asked };
};

describe("heel status checks what the Cloudflare tunnel exposes (#384)", () => {
  it("asks the approval page and the agent plane with no credentials, following no redirect", async () => {
    const { status, asked } = check(TUNNEL_404);
    await status;
    expect(asked.map((a) => a.url)).toEqual([
      "https://heel.example.com/",
      "https://heel-agents.example.com/mcp",
    ]);
    for (const { init } of asked) {
      expect(init?.redirect).toBe("manual");
      expect(init?.credentials).toBe("omit");
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
  });

  it("approvals only: fine when the agent hostname reaches the tunnel's 404, an error page or no DNS", async () => {
    for (const agents of [TUNNEL_404, CLOUDFLARE_530, NO_NAME]) {
      expect(await check(agents).status).toEqual({
        rows: [
          ["Tunnel", "approval page behind Cloudflare Access"],
          ["Agent URL", "this computer only (heel-agents.example.com doesn't reach heel)"],
        ],
        problems: [],
      });
    }
    expect(await check(ACCESS).status).toEqual({
      rows: [
        ["Tunnel", "approval page behind Cloudflare Access"],
        ["Agent URL", "this computer only (heel-agents.example.com is behind Cloudflare Access)"],
      ],
      problems: [],
    });
  });

  it("approvals only: says to restart when the agent hostname still reaches heel", async () => {
    for (const agents of [HEEL_401, HEEL_403]) {
      const { rows, problems } = await check(agents, { approvals: PAGE }).status;
      expect(rows).toEqual([
        ["Tunnel", "approval page without Cloudflare Access"],
        ["Agent URL", "this computer only, but heel-agents.example.com still reaches heel"],
      ]);
      expect(problems).toEqual([
        "heel-agents.example.com still reaches heel's agent plane, though agents connect on this computer only. Restart heel so its tunnel drops that name: heel restart. If it still does after that, something else routes heel-agents.example.com to port 7300.",
      ]);
    }
  });

  it("with agent_public_url: fine when heel answers there, and says how to fix it when it doesn't", async () => {
    expect(await check(HEEL_401, { agentPublicUrl: AGENT_URL }).status).toMatchObject({
      rows: [
        ["Tunnel", "approval page behind Cloudflare Access"],
        ["Agent URL", "https://heel-agents.example.com/mcp"],
      ],
      problems: [],
    });
    expect(await check(ACCESS, { agentPublicUrl: AGENT_URL }).status).toMatchObject({
      rows: [
        ["Tunnel", "approval page behind Cloudflare Access"],
        ["Agent URL", "https://heel-agents.example.com/mcp, behind Cloudflare Access"],
      ],
      problems: [],
    });
    for (const agents of [TUNNEL_404, NO_NAME]) {
      const { rows, problems } = await check(agents, { agentPublicUrl: AGENT_URL }).status;
      expect(rows[1]).toEqual([
        "Agent URL",
        "https://heel-agents.example.com/mcp doesn't reach heel",
      ]);
      expect(problems).toEqual([
        "agent_public_url is https://heel-agents.example.com, but that address doesn't reach heel, so agents on other machines can't connect. If you just added it, restart heel: heel restart. Otherwise route it again with heel init --approve-from cloudflare --hostname heel.example.com --agent-hostname heel-agents.example.com, or drop it with --no-agent-hostname.",
      ]);
    }
  });

  it("never takes a timeout or another error for not exposed", async () => {
    for (const agentPublicUrl of [null, AGENT_URL]) {
      const timedOut = await check(TIMEOUT, { agentPublicUrl, approvals: RESET }).status;
      expect(timedOut.problems).toEqual([]);
      expect(timedOut.rows[0]).toEqual(["Tunnel", "approval page not checked (ECONNRESET)"]);
      expect(timedOut.rows[1]?.[1]).toContain("not checked");
      expect(timedOut.rows[1]?.[1]).toContain("no answer in 3 seconds");
      expect(timedOut.rows[1]?.[1]).not.toContain("doesn't reach");
    }
  });

  it("shows the rows and the problem on the status screen", async () => {
    const tunnel = await check(HEEL_403).status;
    const screen = renderStatus(
      {
        url: "https://heel.example.com",
        ping: { version: "0", passkeys: 1, notifiedDevices: 1 },
        approvals: [],
        agents: [],
        accounts: [],
        pauses: [],
        proposals: [],
        scripts: [],
        tunnel,
      },
      paint(false),
    );
    expect(screen).toContain("Needs you");
    expect(screen).toContain("heel-agents.example.com still reaches heel's agent plane");
    expect(screen).toMatch(/Tunnel +approval page behind Cloudflare Access\n/);
    expect(screen).toMatch(/Agent URL +this computer only, but heel-agents\.example\.com still/);
  });
});
