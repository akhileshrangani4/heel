import { describe, expect, it } from "vitest";
import { headerOf } from "../helpers/https-upstream.ts";
import { exchange, request } from "../helpers/proxy-client.ts";
import { KEY, PLACEHOLDER, proxy, TOKEN, upstream, useUpstream } from "./intercept-helpers.ts";

describe("credential injection at the egress proxy", () => {
  let echoValue: string | undefined;
  useUpstream(() => echoValue);

  it("adds the credential in the auth position only; the placeholder elsewhere arrives unchanged", async () => {
    const p = await proxy();
    const before = upstream.seen.length;
    const tls = await p.open();
    const body = JSON.stringify({ token: PLACEHOLDER });
    const answer = await exchange(
      tls,
      request(
        p.target,
        [
          `POST /echo?key=${PLACEHOLDER} HTTP/1.1`,
          "Host: {target}",
          `Authorization: Bearer ${PLACEHOLDER}`,
          `X-Reflect: ${PLACEHOLDER}`,
        ],
        body,
      ),
    );
    expect(answer.status).toBe(200);
    const seen = upstream.seen[before];
    expect(headerOf(seen?.rawHeaders ?? [], "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headerOf(seen?.rawHeaders ?? [], "x-reflect")).toBe(PLACEHOLDER);
    expect(headerOf(seen?.rawHeaders ?? [], "accept-encoding")).toBe("identity");
    expect(seen?.url).toBe(`/echo?key=${PLACEHOLDER}`);
    expect(seen?.body).toBe(body);
    // The upstream reflected the request, credential included; the proxy scrubbed it.
    expect(answer.body).not.toContain(TOKEN);
    expect(answer.body).toContain("[redacted by heel]");
    expect(p.events).toEqual([
      { target: { host: "127.0.0.1", port: upstream.port }, method: "POST", injected: true },
    ]);
    await p.close();
  });

  it("scrubs the credential's forms from response headers and bodies", async () => {
    const p = await proxy();
    echoValue = Buffer.from(TOKEN).toString("base64");
    try {
      const tls = await p.open();
      const answer = await exchange(tls, request(p.target, ["GET / HTTP/1.1", "Host: {target}"]));
      expect(answer.head).toContain("x-echo: [redacted by heel]");
      expect(answer.body).not.toContain(echoValue);
    } finally {
      echoValue = undefined;
      await p.close();
    }
  });

  it("forwards a request without an auth header without a credential", async () => {
    const p = await proxy();
    const before = upstream.seen.length;
    const tls = await p.open();
    expect(
      (await exchange(tls, request(p.target, ["GET / HTTP/1.1", "Host: {target}"]))).status,
    ).toBe(200);
    expect(headerOf(upstream.seen[before]?.rawHeaders ?? [], "authorization")).toBeUndefined();
    await p.close();
  });

  it("injects into a named header", async () => {
    const p = await proxy({ auth: KEY });
    const before = upstream.seen.length;
    const tls = await p.open();
    await exchange(
      tls,
      request(p.target, ["GET / HTTP/1.1", "Host: {target}", `X-Api-Key: ${PLACEHOLDER}`]),
    );
    expect(headerOf(upstream.seen[before]?.rawHeaders ?? [], "x-api-key")).toBe(TOKEN);
    await p.close();
  });

  it.each([
    [
      "a foreign Authorization value",
      ["GET / HTTP/1.1", "Host: {target}", "Authorization: Bearer stolen"],
      403,
      "credential_mismatch",
    ],
    [
      "a Host other than the CONNECT target",
      ["GET / HTTP/1.1", "Host: api.github.com", `Authorization: Bearer ${PLACEHOLDER}`],
      403,
      "host_mismatch",
    ],
    [
      "an absolute-form target",
      ["GET https://api.github.com/ HTTP/1.1", "Host: {target}"],
      400,
      "bad_target",
    ],
    [
      "an h2c upgrade",
      [
        "GET / HTTP/1.1",
        "Host: {target}",
        "Connection: Upgrade, HTTP2-Settings",
        "Upgrade: h2c",
        "HTTP2-Settings: AAMAAABkAARAAAAAAAIAAAAA",
      ],
      400,
      "unsupported_upgrade",
    ],
  ] as const)("refuses %s, and nothing reaches the upstream", async (_, lines, status, reason) => {
    const p = await proxy();
    const before = upstream.seen.length;
    const tls = await p.open();
    const answer = await exchange(tls, request(p.target, [...lines]));
    expect(answer.status).toBe(status);
    expect(answer.body).toContain(reason);
    expect(upstream.seen.length).toBe(before);
    await p.close();
  });

  it("refuses a CONNECT inside the tunnel", async () => {
    const p = await proxy();
    const tls = await p.open();
    const answer = await exchange(tls, "CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n");
    expect(answer.status).toBe(405);
    expect(p.events.at(-1)?.refused).toBe("nested_connect");
    await p.close();
  });

  it("refuses a client that offers only HTTP/2", async () => {
    const p = await proxy();
    await expect(p.open(["h2"])).rejects.toThrow();
    await p.close();
  });
});
