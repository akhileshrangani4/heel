import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSandboxCa } from "../../src/runner/ca.ts";
import { EgressConfigError } from "../../src/runner/egress.ts";
import { startEgressProxy } from "../../src/runner/egress-proxy.ts";
import { headerOf } from "../helpers/https-upstream.ts";
import { exchange, request } from "../helpers/proxy-client.ts";
import {
  BEARER,
  dir,
  PLACEHOLDER,
  proxy,
  TOKEN,
  upstream,
  useUpstream,
} from "./intercept-helpers.ts";

function firstRequest(kind: string, target: string): string {
  if (kind === "upgrade") {
    return [
      `GET /socket HTTP/1.1`,
      `Host: ${target}`,
      "Connection: Upgrade",
      "Upgrade: websocket",
      `Authorization: Bearer ${PLACEHOLDER}`,
      "",
      "",
    ].join("\r\n");
  }
  return "CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n";
}

describe("credential injection at the egress proxy", () => {
  useUpstream();

  it("reads the credential per request, so a rotated or revoked one takes effect at once", async () => {
    let current: string | null = "first-token-0123";
    const p = await proxy({
      credential: async () => {
        if (current === null) throw new Error("disconnected");
        return current;
      },
    });
    const before = upstream.seen.length;
    const send = async () =>
      exchange(
        await p.open(),
        request(p.target, [
          "GET / HTTP/1.1",
          "Host: {target}",
          `Authorization: Bearer ${PLACEHOLDER}`,
        ]),
      );
    await send();
    current = "second-token-4567";
    await send();
    current = null;
    const refused = await send();
    expect(upstream.seen.slice(before).map((r) => headerOf(r.rawHeaders, "authorization"))).toEqual(
      ["Bearer first-token-0123", "Bearer second-token-4567"],
    );
    expect(refused.status).toBe(503);
    expect(refused.body).toContain("credential_unavailable");
    await p.close();
  });

  it("verifies the upstream's certificate", async () => {
    const other = await createSandboxCa(["127.0.0.1"]);
    const p = await proxy({ upstreamCa: [other.certificate] });
    const before = upstream.seen.length;
    const answer = await exchange(
      await p.open(),
      request(p.target, [
        "GET / HTTP/1.1",
        "Host: {target}",
        `Authorization: Bearer ${PLACEHOLDER}`,
      ]),
    );
    expect(answer.status).toBe(502);
    expect(upstream.seen.length).toBe(before);
    await p.close();
  });

  it("serves several requests on one kept-alive connection, checking each", async () => {
    const p = await proxy();
    const before = upstream.seen.length;
    const tls = await p.open();
    const keepAlive = (auth: string) =>
      [
        `GET / HTTP/1.1`,
        `Host: ${p.target}`,
        `Authorization: ${auth}`,
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");
    tls.write(keepAlive(`Bearer ${PLACEHOLDER}`));
    tls.write(keepAlive("Bearer stolen"));
    const answer = await exchange(
      tls,
      request(p.target, [
        "GET / HTTP/1.1",
        "Host: {target}",
        `Authorization: Bearer ${PLACEHOLDER}`,
      ]),
    );
    const statuses = [
      ...`${answer.head}\r\n\r\n${answer.body}`.matchAll(/HTTP\/1\.1 (\d{3})/g),
    ].map((m) => m[1]);
    expect(statuses).toEqual(["200", "403", "200"]);
    expect(upstream.seen.slice(before).map((r) => headerOf(r.rawHeaders, "authorization"))).toEqual(
      [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`],
    );
    await p.close();
  });

  it("rewrites a websocket upgrade like any request, then pipes it", async () => {
    const p = await proxy();
    const before = upstream.seen.length;
    const tls = await p.open();
    const reply = await new Promise<string>((resolve, reject) => {
      let text = "";
      tls.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
        if (text.includes("\r\n\r\n") && text.includes("ping")) resolve(text);
        else if (text.includes("\r\n\r\n") && !text.includes("ping")) tls.write("ping");
      });
      tls.once("error", reject);
      tls.write(
        [
          `GET /socket HTTP/1.1`,
          `Host: ${p.target}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          `Authorization: Bearer ${PLACEHOLDER}`,
          "",
          "",
        ].join("\r\n"),
      );
    });
    expect(reply).toMatch(/^HTTP\/1\.1 101 /);
    expect(headerOf(upstream.seen[before]?.rawHeaders ?? [], "authorization")).toBe(
      `Bearer ${TOKEN}`,
    );
    tls.destroy();
    await p.close();
  });

  it.each(["upgrade", "connect"])(
    "survives a client that resets mid-%s while heel is still deciding",
    async (kind) => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const p = await proxy({
        credential: async () => {
          await gate;
          return TOKEN;
        },
      });
      const tls = await p.open();
      tls.on("error", () => {});
      tls.write(firstRequest(kind, p.target));
      await new Promise((resolve) => setTimeout(resolve, 50));
      tls.raw.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      // An unhandled socket error here would fail the run; heel carries on serving.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const answer = await exchange(
        await p.open(),
        request(p.target, ["GET / HTTP/1.1", "Host: {target}"]),
      );
      expect(answer.status).toBe(200);
      await p.close();
    },
  );

  it("refuses a credential host that isn't allowlisted", async () => {
    const ca = await createSandboxCa(["127.0.0.1"]);
    await expect(
      startEgressProxy({
        socketPath: join(dir, "bad.sock"),
        allow: ["api.github.com"],
        inject: {
          hosts: ["127.0.0.1:9"],
          intercept: { ca, auth: BEARER, placeholder: PLACEHOLDER, credential: async () => TOKEN },
        },
      }),
    ).rejects.toBeInstanceOf(EgressConfigError);
  });
});
