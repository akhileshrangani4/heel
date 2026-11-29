import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import { createSandboxCa, type SandboxCa } from "../../src/runner/ca.ts";
import { type CredentialAuth, PLACEHOLDER_PREFIX } from "../../src/runner/credential-auth.ts";
import { startEgressProxy } from "../../src/runner/egress-proxy.ts";
import type { InterceptEvent } from "../../src/runner/tunnel.ts";
import { httpsUpstream } from "../helpers/https-upstream.ts";
import { secure, tunnel } from "../helpers/proxy-client.ts";

export const PLACEHOLDER = `${PLACEHOLDER_PREFIX}0123456789abcdef`;
export const TOKEN = "real-token-0123456789";
export const BEARER: CredentialAuth = { type: "authorization", schemes: ["bearer"] };
export const KEY: CredentialAuth = { type: "header", name: "x-api-key" };

export let dir: string;
export let upstream: Awaited<ReturnType<typeof httpsUpstream>>;
let proxies = 0;

/**
 * Starts one HTTPS upstream, answering with what `echo` returns, and a directory for proxy
 * sockets, for the tests of the calling describe; both go away after its last test.
 */
export function useUpstream(echo: () => string | undefined = () => undefined): void {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "heel-intercept-test-"));
    upstream = await httpsUpstream({ echo });
  });
  afterAll(async () => {
    await upstream.close();
    await rm(dir, { recursive: true, force: true });
  });
}

export async function proxy(
  options: {
    auth?: CredentialAuth;
    credential?: () => Promise<string>;
    upstreamCa?: readonly string[];
  } = {},
) {
  const target = `127.0.0.1:${upstream.port}`;
  const ca: SandboxCa = await createSandboxCa(["127.0.0.1"]);
  const events: InterceptEvent[] = [];
  const started = await startEgressProxy({
    socketPath: join(dir, `p${proxies++}.sock`),
    allow: [target],
    inject: {
      hosts: [target],
      intercept: {
        ca,
        auth: options.auth ?? BEARER,
        placeholder: PLACEHOLDER,
        credential: options.credential ?? (async () => TOKEN),
        upstreamCa: options.upstreamCa ?? [upstream.ca],
        onRequest: (event) => events.push(event),
      },
    },
  });
  return {
    target,
    ca,
    events,
    async open(alpn?: string[]) {
      const { status, socket } = await tunnel(started.socketPath, target);
      expect(status).toBe("HTTP/1.1 200 Connection Established");
      return Object.assign(await secure(socket, ca.certificate, alpn), { raw: socket });
    },
    close: () => started.close(),
  };
}
