import { describe, expect, it } from "vitest";
import { detectAuth } from "../../src/definitions/mcp/detect-auth.ts";
import { publicOnlyFetch } from "../../src/definitions/mcp/public-only.ts";
import { oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";

/**
 * Asking a remote MCP server how it signs in, before anyone connects it:
 * OAuth metadata means oauth, an anonymous answer means none, a refusal
 * means a key, and anything heel couldn't tell is unknown, never none.
 */

const URL_ = "https://mcp.example.com/mcp";

type Route = (request: Request) => Response | Promise<Response>;

/** A fake server: `routes` by path, 404 for any other, and every request it saw. */
function server(routes: Record<string, Route>) {
  const seen: Request[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    seen.push(request.clone());
    const route = routes[new URL(request.url).pathname];
    if (route === undefined) return new Response("not found", { status: 404 });
    return route(request);
  };
  return { fetch, seen };
}

const ok = () => Response.json({ jsonrpc: "2.0", id: 1, result: {} });
const unauthorized = () => new Response(null, { status: 401 });
const resource = () => Response.json({ resource: URL_, authorization_servers: [URL_] });
const authServer = () =>
  Response.json({
    issuer: "https://mcp.example.com",
    authorization_endpoint: "https://mcp.example.com/authorize",
    token_endpoint: "https://mcp.example.com/token",
    response_types_supported: ["code"],
  });

describe("detectAuth", () => {
  it("finds OAuth on a server that wants sign-in (protected-resource metadata)", async () => {
    const upstream = oauthUpstream();
    expect((await detectAuth(UPSTREAM_MCP_URL, upstream.fetch)).kind).toBe("oauth");
  });

  it("finds OAuth on a server that answers anonymously but still publishes it", async () => {
    const s = server({ "/mcp": ok, "/.well-known/oauth-protected-resource/mcp": resource });
    expect((await detectAuth(URL_, s.fetch)).kind).toBe("oauth");
  });

  it("looks for protected-resource metadata path-suffixed first, then at the root", async () => {
    const s = server({ "/mcp": unauthorized, "/.well-known/oauth-protected-resource": resource });
    expect((await detectAuth(URL_, s.fetch)).kind).toBe("oauth");
    expect(s.seen.map((r) => new URL(r.url).pathname)).toEqual([
      "/mcp",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ]);
  });

  it("follows the resource_metadata a WWW-Authenticate challenge names", async () => {
    const s = server({
      "/mcp": () =>
        new Response(null, {
          status: 401,
          headers: {
            "www-authenticate": `Bearer resource_metadata="https://mcp.example.com/meta/notes"`,
          },
        }),
      "/meta/notes": resource,
    });
    expect((await detectAuth(URL_, s.fetch)).kind).toBe("oauth");
    expect(s.seen.map((r) => new URL(r.url).pathname)).toContain("/meta/notes");
  });

  it("finds OAuth from authorization-server metadata alone (RFC 8414, then OIDC)", async () => {
    const oauth = server({
      "/mcp": unauthorized,
      "/.well-known/oauth-authorization-server": authServer,
    });
    expect((await detectAuth(URL_, oauth.fetch)).kind).toBe("oauth");
    const oidc = server({ "/mcp": unauthorized, "/.well-known/openid-configuration": authServer });
    expect((await detectAuth(URL_, oidc.fetch)).kind).toBe("oauth");
  });

  it("says none for a server that answers anonymously and publishes no OAuth", async () => {
    const s = server({ "/mcp": ok });
    expect(await detectAuth(URL_, s.fetch)).toEqual({ kind: "none", refused: null });
  });

  it("isn't fooled by a catch-all page on the well-known paths", async () => {
    const s = server({ "/mcp": ok });
    const catchAll = async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname.startsWith("/.well-known/")) {
        return new Response("<html>hello</html>", { headers: { "content-type": "text/html" } });
      }
      return s.fetch(request);
    };
    expect((await detectAuth(URL_, catchAll)).kind).toBe("none");
  });

  it("says key for a server that refuses an anonymous request and publishes no OAuth", async () => {
    expect((await detectAuth(URL_, server({ "/mcp": unauthorized }).fetch)).kind).toBe("key");
    const forbidden = server({ "/mcp": () => new Response(null, { status: 403 }) });
    expect((await detectAuth(URL_, forbidden.fetch)).kind).toBe("key");
  });

  it("says unknown, never none, when heel can't reach the server", async () => {
    const down = async () => {
      throw new TypeError("fetch failed");
    };
    expect((await detectAuth(URL_, down)).kind).toBe("unknown");
    expect((await detectAuth("not a url", server({}).fetch)).kind).toBe("unknown");
  });

  it("says unknown for an answer that is neither yes nor no", async () => {
    const broken = server({ "/mcp": () => new Response("oops", { status: 500 }) });
    expect((await detectAuth(URL_, broken.fetch)).kind).toBe("unknown");
    const moved = server({ "/mcp": () => new Response(null, { status: 404 }) });
    expect((await detectAuth(URL_, moved.fetch)).kind).toBe("unknown");
  });

  it("says unknown, not none, when a metadata lookup fails after an anonymous answer", async () => {
    const s = server({
      "/mcp": ok,
      "/.well-known/oauth-protected-resource/mcp": () => new Response(null, { status: 503 }),
    });
    expect((await detectAuth(URL_, s.fetch)).kind).toBe("unknown");
  });

  it("gives up at its deadline and says unknown", async () => {
    const hangs = (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const started = Date.now();
    expect((await detectAuth(URL_, hangs, { timeoutMs: 50 })).kind).toBe("unknown");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("reads no more than a capped metadata document, and says unknown past it", async () => {
    const huge = `{"resource":"${"x".repeat(200_000)}"}`;
    const s = server({
      "/mcp": ok,
      "/.well-known/oauth-protected-resource/mcp": () =>
        new Response(huge, { headers: { "content-type": "application/json" } }),
    });
    expect((await detectAuth(URL_, s.fetch)).kind).toBe("unknown");
  });

  it("sends an anonymous initialize and never reads the server's open stream", async () => {
    const s = server({
      "/mcp": () =>
        new Response(new ReadableStream({ start() {} }), {
          headers: { "content-type": "text/event-stream" },
        }),
    });
    expect((await detectAuth(URL_, s.fetch, { timeoutMs: 2_000 })).kind).toBe("none");
    const first = s.seen[0] as Request;
    expect(first.method).toBe("POST");
    expect(((await first.json()) as { method: string }).method).toBe("initialize");
    for (const request of s.seen) {
      expect(request.headers.get("authorization")).toBeNull();
      expect(request.headers.get("cookie")).toBeNull();
    }
  });

  it("through publicOnlyFetch, says unknown with heel's reason for a private host", async () => {
    const s = server({ "/mcp": ok });
    const detected = await detectAuth(
      URL_,
      publicOnlyFetch(s.fetch, async () => ["10.0.0.5"]),
    );
    expect(detected.kind).toBe("unknown");
    expect(detected.refused).toContain("private address");
    expect(s.seen).toEqual([]);
  });
});
