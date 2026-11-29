/**
 * Regressions from the security review of credential injection at the egress
 * proxy (PR #78). Each test pins one way the proxy could leak the credential,
 * crash heel, let a request past its checks, or hold resources.
 */
import { describe, expect, it, onTestFinished } from "vitest";
import type { CredentialAuth } from "../../src/runner/credential-auth.ts";
import { httpsUpstream } from "../helpers/https-upstream.ts";
import { exchange, request } from "../helpers/proxy-client.ts";
import { leakedForms } from "../helpers/token-forms.ts";
import { PLACEHOLDER, proxyTo, raw, settle, TOKEN, useSocketDir } from "./hardening-helpers.ts";

const BASIC: CredentialAuth = { type: "authorization", schemes: ["basic"] };
const b64 = (text: string) => Buffer.from(text).toString("base64");

useSocketDir();

describe("the response scrub", () => {
  it("catches a basic credential re-aligned by a user name the sandbox chose", async () => {
    const upstream = await httpsUpstream();
    onTestFinished(() => upstream.close());
    const p = await proxyTo(upstream.port, upstream.ca, { auth: BASIC });
    for (const user of ["", "a", "ab", "abc"]) {
      const answer = await exchange(
        await p.open(),
        request(p.target, [
          "GET / HTTP/1.1",
          "Host: {target}",
          `Authorization: Basic ${b64(`${user}:${PLACEHOLDER}`)}`,
        ]),
      );
      expect(answer.status).toBe(200);
      expect(leakedForms(answer.body, TOKEN), `user ${JSON.stringify(user)}`).toEqual([]);
    }
  });

  it("catches the credential base64-encoded at any offset by an upstream that encodes what it got", async () => {
    // The upstream answers with the whole request it received, base64-encoded.
    const upstream = await raw((received, socket) => {
      const body = received.toString("base64");
      socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    });
    for (const pad of ["", "x", "xy"]) {
      const p = await proxyTo(upstream.port, upstream.ca);
      const answer = await exchange(
        await p.open(),
        request(p.target, [
          `GET /${pad} HTTP/1.1`,
          "Host: {target}",
          `Authorization: Bearer ${PLACEHOLDER}`,
        ]),
      );
      expect(leakedForms(answer.body, TOKEN), `pad ${JSON.stringify(pad)}`).toEqual([]);
    }
  });

  it("never passes the upstream's reason phrase through", async () => {
    const upstream = await raw((_received, socket) => {
      socket.end(`HTTP/1.1 200 OK ${TOKEN}\r\nContent-Length: 2\r\n\r\nhi`);
    });
    const p = await proxyTo(upstream.port, upstream.ca);
    const answer = await exchange(
      await p.open(),
      request(p.target, [
        "GET / HTTP/1.1",
        "Host: {target}",
        `Authorization: Bearer ${PLACEHOLDER}`,
      ]),
    );
    expect(answer.head.split("\r\n")[0]).toBe("HTTP/1.1 200 OK");
    expect(answer.head).not.toContain(TOKEN);
  });
});

describe("a hostile upstream", () => {
  it.each([
    ["status 099", "HTTP/1.1 099 Odd\r\nContent-Length: 0\r\n\r\n"],
    ["status 1000", "HTTP/1.1 1000 Odd\r\nContent-Length: 0\r\n\r\n"],
  ])("answering with %s gets the client a 502, and heel keeps running", async (_, line) => {
    const upstream = await raw((_received, socket) => socket.end(line));
    const p = await proxyTo(upstream.port, upstream.ca);
    const answer = await exchange(
      await p.open(),
      request(p.target, ["GET / HTTP/1.1", "Host: {target}"]),
    );
    expect(answer.status).toBe(502);
  });

  it("answering an upgrade with a bad status gets the client a 502", async () => {
    const upstream = await raw((_received, socket) =>
      socket.end("HTTP/1.1 099 Odd\r\nContent-Length: 0\r\n\r\n"),
    );
    const p = await proxyTo(upstream.port, upstream.ca);
    const answer = await exchange(
      await p.open(),
      [
        "GET /socket HTTP/1.1",
        `Host: ${p.target}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "",
        "",
      ].join("\r\n"),
    );
    expect(answer.status).toBe(502);
  });
});

describe("request framing", () => {
  it.each(["GET", "DELETE", "OPTIONS"])(
    "re-frames a chunked %s body, so nothing in it can ride along as a second request",
    async (method) => {
      const upstream = await raw((_received, socket) =>
        socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"),
      );
      const p = await proxyTo(upstream.port, upstream.ca);
      const smuggled = `GET /smuggled HTTP/1.1\r\nHost: evil.example\r\nAuthorization: Bearer stolen\r\n\r\n`;
      const chunk = `${Buffer.byteLength(smuggled).toString(16)}\r\n${smuggled}\r\n0\r\n\r\n`;
      await exchange(
        await p.open(),
        `${method} / HTTP/1.1\r\nHost: ${p.target}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${chunk}`,
      );
      await settle(100);
      const wire = upstream.received[0]?.toString("latin1") ?? "";
      const [head = "", body = ""] = wire.split(/\r\n\r\n([\s\S]*)/);
      expect(head).toMatch(/^.* \/ HTTP\/1\.1\r\n/);
      expect(head.toLowerCase()).toContain("transfer-encoding: chunked");
      // The upstream reads exactly one chunked body: the smuggled request is data inside it.
      expect(body.startsWith(`${Buffer.byteLength(smuggled).toString(16)}\r\nGET /smuggled`)).toBe(
        true,
      );
      expect(body.endsWith("\r\n0\r\n\r\n")).toBe(true);
    },
  );

  it("keeps a Content-Length body exactly as sent", async () => {
    const upstream = await raw((_received, socket) =>
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"),
    );
    const p = await proxyTo(upstream.port, upstream.ca);
    await exchange(
      await p.open(),
      request(p.target, ["DELETE /x HTTP/1.1", "Host: {target}"], "hello"),
    );
    await settle(100);
    const wire = upstream.received[0]?.toString("latin1") ?? "";
    expect(wire.toLowerCase()).toContain("content-length: 5");
    expect(wire.endsWith("\r\n\r\nhello")).toBe(true);
  });
});
