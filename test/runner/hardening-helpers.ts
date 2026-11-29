import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, onTestFinished } from "vitest";
import { createSandboxCa } from "../../src/runner/ca.ts";
import { type CredentialAuth, PLACEHOLDER_PREFIX } from "../../src/runner/credential-auth.ts";
import { type EgressProxyOptions, startEgressProxy } from "../../src/runner/egress-proxy.ts";
import { rawTlsUpstream } from "../helpers/https-upstream.ts";
import { secure, tunnel } from "../helpers/proxy-client.ts";

/** Made per run: a fixed random-looking string here reads as a leaked secret to scanners. */
export const TOKEN = randomBytes(24).toString("base64url");
export const PLACEHOLDER = `${PLACEHOLDER_PREFIX}0123456789abcdef0123`;
const BEARER: CredentialAuth = { type: "authorization", schemes: ["bearer"] };

let dir: string;
let count = 0;

/** Makes a directory for the calling file's proxy sockets, removed after its last test. */
export function useSocketDir(): void {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "heel-harden-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
}

/** A proxy injecting into `127.0.0.1:<port>`, with a client that opens tunnels through it. */
export async function proxyTo(
  port: number,
  upstreamCa: string,
  options: {
    auth?: CredentialAuth;
    credential?: () => Promise<string>;
    intercept?: { headerTimeoutMs?: number; idleTimeoutMs?: number };
    proxy?: Partial<Pick<EgressProxyOptions, "headTimeoutMs" | "maxConnections">>;
  } = {},
) {
  const target = `127.0.0.1:${port}`;
  const ca = await createSandboxCa(["127.0.0.1"]);
  const started = await startEgressProxy({
    socketPath: join(dir, `h${count++}.sock`),
    allow: [target],
    ...options.proxy,
    inject: {
      hosts: [target],
      intercept: {
        ca,
        auth: options.auth ?? BEARER,
        placeholder: PLACEHOLDER,
        credential: options.credential ?? (async () => TOKEN),
        upstreamCa: [upstreamCa],
        ...options.intercept,
      },
    },
  });
  onTestFinished(() => started.close());
  return {
    target,
    socketPath: started.socketPath,
    async open() {
      const { status, socket } = await tunnel(started.socketPath, target);
      expect(status).toBe("HTTP/1.1 200 Connection Established");
      const tls = await secure(socket, ca.certificate);
      tls.on("error", () => {});
      return Object.assign(tls, { raw: socket });
    },
    close: () => started.close(),
  };
}

export async function raw(respond: Parameters<typeof rawTlsUpstream>[0]) {
  const upstream = await rawTlsUpstream(respond);
  onTestFinished(() => upstream.close());
  return upstream;
}

export const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
