/**
 * Regressions from the security review of credential injection at the egress
 * proxy (PR #78). Each test pins one way the proxy could leak the credential,
 * crash heel, let a request past its checks, or hold resources.
 */
import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import { tunnel } from "../helpers/proxy-client.ts";
import { PLACEHOLDER, proxyTo, raw, settle, TOKEN, useSocketDir } from "./hardening-helpers.ts";

function upgradeHeaders(upgrade: boolean): string[] {
  if (!upgrade) return [];
  return ["Connection: Upgrade", "Upgrade: websocket"];
}

useSocketDir();

describe("resources", () => {
  it("doesn't send the authenticated request when the client left while heel read the credential", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const upstream = await raw((_received, socket) =>
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"),
    );
    const p = await proxyTo(upstream.port, upstream.ca, {
      credential: async () => {
        await gate;
        return TOKEN;
      },
    });
    for (const upgrade of [false, true]) {
      const tls = await p.open();
      tls.write(
        [
          "GET / HTTP/1.1",
          `Host: ${p.target}`,
          `Authorization: Bearer ${PLACEHOLDER}`,
          ...upgradeHeaders(upgrade),
          "",
          "",
        ].join("\r\n"),
      );
      await settle(50);
      tls.destroy();
    }
    await settle(50);
    release();
    await settle(150);
    expect(upstream.received).toEqual([]);
  });

  it("closes the upstream when a websocket client leaves before the upstream answers", async () => {
    const upstream = await raw(() => {}); // never answers
    const p = await proxyTo(upstream.port, upstream.ca);
    const tls = await p.open();
    tls.write(
      [
        "GET / HTTP/1.1",
        `Host: ${p.target}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "",
        "",
      ].join("\r\n"),
    );
    await settle(150);
    expect(upstream.open()).toBe(1);
    tls.destroy();
    await settle(150);
    expect(upstream.open()).toBe(0);
  });

  it("closing the proxy closes upstream connections still waiting for an answer", async () => {
    const upstream = await raw(() => {}); // never answers
    const p = await proxyTo(upstream.port, upstream.ca);
    const tls = await p.open();
    tls.write(["GET / HTTP/1.1", `Host: ${p.target}`, "", ""].join("\r\n"));
    await settle(150);
    expect(upstream.open()).toBe(1);
    await p.close();
    await settle(150);
    expect(upstream.open()).toBe(0);
  });

  it("drops a client that dribbles request headers past the deadline", async () => {
    const upstream = await raw((_received, socket) =>
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"),
    );
    const p = await proxyTo(upstream.port, upstream.ca, { intercept: { headerTimeoutMs: 300 } });
    const tls = await p.open();
    let closed = false;
    tls.on("close", () => {
      closed = true;
    });
    tls.write("GET / HTTP/1.1\r\n");
    for (let i = 0; i < 6; i++) {
      await settle(100);
      if (!closed) tls.write(`X-Slow-${i}: 1\r\n`);
    }
    expect(closed).toBe(true);
  });

  it("drops a CONNECT whose head never finishes", async () => {
    const upstream = await raw(() => {});
    const p = await proxyTo(upstream.port, upstream.ca, { proxy: { headTimeoutMs: 200 } });
    const socket = connect(p.socketPath);
    socket.on("error", () => {});
    socket.resume();
    socket.write("CONNECT 127.0.0.1:1 HTTP/1.1\r\n");
    const closed = await new Promise<boolean>((resolve) => {
      socket.once("close", () => resolve(true));
      setTimeout(() => resolve(false), 1_000);
    });
    expect(closed).toBe(true);
  });

  it("refuses connections past its cap", async () => {
    const upstream = await raw(() => {});
    const p = await proxyTo(upstream.port, upstream.ca, { proxy: { maxConnections: 2 } });
    const held = [await tunnel(p.socketPath, p.target), await tunnel(p.socketPath, p.target)];
    expect(held.map((h) => h.status)).toEqual([
      "HTTP/1.1 200 Connection Established",
      "HTTP/1.1 200 Connection Established",
    ]);
    const third = await tunnel(p.socketPath, p.target);
    expect(third.status).toBe("HTTP/1.1 503 Service Unavailable");
    third.socket.destroy();
    for (const h of held) h.socket.destroy();
    await settle(50);
    const fourth = await tunnel(p.socketPath, p.target);
    expect(fourth.status).toBe("HTTP/1.1 200 Connection Established");
    fourth.socket.destroy();
  });
});
