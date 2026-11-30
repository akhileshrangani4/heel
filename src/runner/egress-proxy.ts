/**
 * heel's egress proxy. A sandbox has its own
 * network namespace with nothing but loopback; its only route out is this
 * proxy, reached through a Unix socket bind-mounted into the sandbox. The
 * proxy speaks HTTP `CONNECT` and opens a tunnel only to an allowlisted
 * `host:port`. A client that ignores the proxy has no route at all.
 * Which targets it opens is decided in egress.ts.
 *
 * For the hosts a sandbox's credential goes to (`inject`), the proxy doesn't
 * tunnel blindly: it terminates TLS and adds the credential itself (see
 * intercept.ts), so the sandbox never holds it.
 *
 * On macOS there is no network namespace and Seatbelt can only scope a TCP
 * target, so the proxy listens on a fresh port on `127.0.0.1` instead, the
 * one destination that sandbox's profile allows. Other sandboxes can't reach
 * it, but any process outside a sandbox can. Without the sandbox's random
 * placeholder it gets tunnels to the allowlist (never to private addresses),
 * nothing it couldn't do itself. With it, it gets the credential added to its
 * requests to the credential hosts while the sandbox runs, and the
 * placeholder is in the program's environment, which any process of heel's
 * user can read on macOS. So heel should run as its own user there, where
 * only heel and its sandboxes can read it (docs/security.md).
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { STATUS_CODES } from "node:http";
import { connect, createServer, type Server, type Socket } from "node:net";
import {
  decideEgress,
  EgressConfigError,
  type EgressDecision,
  type EgressTarget,
  isAllowlisted,
  parseConnectRequest,
  parseEgressAllow,
} from "./egress.ts";
import { intercept } from "./intercept.ts";
import type { InterceptOptions } from "./tunnel.ts";

export interface EgressProxyOptions {
  /** Where to listen; the caller owns the directory and its permissions. */
  readonly socketPath: string;
  /** `host` (port 443) or `host:port`, e.g. `api.github.com`, `example.com:8443`, `[::1]:9000`. */
  readonly allow: readonly string[];
  /** Called once per CONNECT, for audit. */
  readonly onDecision?: (decision: EgressDecision) => void;
  /** A connection failed for a reason other than the decision or the network; it was closed. */
  readonly onError?: (error: unknown) => void;
  /** Injectable for tests; defaults to the system resolver. */
  readonly resolve?: (host: string) => Promise<readonly string[]>;
  readonly connectTimeoutMs?: number;
  /** How long a client may take to send its CONNECT head (default 10 s). */
  readonly headTimeoutMs?: number;
  /** Most client connections open at once (default 64); more are refused with 503. */
  readonly maxConnections?: number;
  /**
   * Credential hosts: `host[:port]` entries, each also in `allow`, whose
   * tunnels heel opens itself to add the credential.
   */
  readonly inject?: {
    readonly hosts: readonly string[];
    readonly intercept: Omit<InterceptOptions, "connectTimeoutMs">;
  };
}

export interface EgressProxy {
  readonly socketPath: string;
  close(): Promise<void>;
}

/** The proxy on a loopback port, for Seatbelt (macOS). */
export interface LoopbackEgressProxy {
  readonly port: number;
  close(): Promise<void>;
}

const HEAD_TIMEOUT_MS = 10_000;
const MAX_CONNECTIONS = 64;
const MAX_HEADER_BYTES = 8 * 1024;
const HEADER_END = Buffer.from("\r\n\r\n");

async function systemResolve(host: string): Promise<readonly string[]> {
  const results = await dnsLookup(host, { all: true, verbatim: true });
  return results.map((result) => result.address);
}

function interceptWith(inject: EgressProxyOptions["inject"], connectTimeoutMs: number) {
  if (inject === undefined) return undefined;
  return { ...inject.intercept, connectTimeoutMs };
}

function connectTarget(head: string | undefined): EgressTarget | undefined {
  if (head === undefined) return undefined;
  return parseConnectRequest(head);
}

/** A request heel couldn't read is a 400; one it read and refused, a 403. */
function refusalStatus(reason: string): 400 | 403 {
  if (reason === "bad_request") return 400;
  return 403;
}

/** Starts the proxy on `socketPath`. Every connection is one CONNECT, then a raw tunnel. */
export async function startEgressProxy(options: EgressProxyOptions): Promise<EgressProxy> {
  const { server, close } = proxyServer(options);
  await listen(server, { path: options.socketPath });
  return { socketPath: options.socketPath, close };
}

/** Starts the proxy on a free port on `127.0.0.1`. */
export async function startLoopbackEgressProxy(
  options: Omit<EgressProxyOptions, "socketPath">,
): Promise<LoopbackEgressProxy> {
  const { server, close } = proxyServer(options);
  await listen(server, { host: "127.0.0.1", port: 0 });
  const address = server.address();
  if (address === null || typeof address === "string") {
    await close();
    throw new Error("the egress proxy has no loopback port");
  }
  return { port: address.port, close };
}

function proxyServer(options: Omit<EgressProxyOptions, "socketPath">): {
  server: Server;
  close: () => Promise<void>;
} {
  const allowed = parseEgressAllow(options.allow);
  if (!allowed.ok) throw new EgressConfigError(allowed.message);
  const allow = allowed.targets;
  const resolve = options.resolve ?? systemResolve;
  const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
  const injected = parseEgressAllow(options.inject?.hosts ?? []);
  if (!injected.ok) throw new EgressConfigError(injected.message);
  const inject = injected.targets;
  const outside = inject.find((target) => !isAllowlisted(allow, target));
  if (outside !== undefined) {
    throw new EgressConfigError(
      `credential host ${outside.host}:${outside.port} isn't allowlisted`,
    );
  }
  const interceptOptions = interceptWith(options.inject, connectTimeoutMs);
  const sockets = new Set<Socket>();
  const clients = new Set<Socket>();
  const maxConnections = options.maxConnections ?? MAX_CONNECTIONS;
  const headTimeoutMs = options.headTimeoutMs ?? HEAD_TIMEOUT_MS;
  // Hooks the caller supplied must not throw out of a socket handler and take heel down.
  const onDecision = (decision: EgressDecision): void => {
    try {
      options.onDecision?.(decision);
    } catch {
      // Audit is best effort here; the decision stands.
    }
  };
  const onError = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      // Nowhere left to report it.
    }
  };

  const server: Server = createServer((client) => {
    client.on("error", () => client.destroy());
    // Tracked even when refused, so closing the proxy never waits on a client that won't hang up.
    sockets.add(client);
    client.on("close", () => {
      clients.delete(client);
      sockets.delete(client);
    });
    if (clients.size >= maxConnections) {
      refuse(client, 503, "too_many_connections");
      return;
    }
    clients.add(client);
    readHead(client, headTimeoutMs)
      .then(async ({ head, rest }) => {
        const decision = await decideEgress(allow, connectTarget(head), resolve);
        onDecision(decision);
        if (!decision.allowed) {
          refuse(client, refusalStatus(decision.reason), decision.reason);
          return;
        }
        if (interceptOptions !== undefined && isAllowlisted(inject, decision.target)) {
          // A client that sends before the tunnel is open can't be read through TLS here.
          if (rest.length > 0) {
            refuse(client, 400, "early_data");
            return;
          }
          await intercept(client, decision.target, decision.address, interceptOptions, sockets);
          return;
        }
        tunnel(client, rest, decision.address, decision.target.port, connectTimeoutMs, sockets);
      })
      .catch((error: unknown) => {
        client.destroy();
        onError(error);
      });
  });

  const close = (): Promise<void> =>
    new Promise<void>((resolveClose) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolveClose());
    });
  return { server, close };
}

function listen(
  server: Server,
  at: { path: string } | { host: string; port: number },
): Promise<void> {
  return new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(at, () => {
      server.off("error", reject);
      resolveListen();
    });
  });
}

/**
 * Reads up to the end of the request headers; `head` is undefined when they
 * are too long, cut off, or not done within `timeoutMs`.
 */
function readHead(
  client: Socket,
  timeoutMs: number,
): Promise<{ head: string | undefined; rest: Buffer }> {
  return new Promise((resolve) => {
    let buffered = Buffer.alloc(0);
    const timer = setTimeout(() => finish(undefined, Buffer.alloc(0)), timeoutMs);
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf(HEADER_END);
      if (end !== -1) {
        finish(
          buffered.subarray(0, end).toString("latin1"),
          buffered.subarray(end + HEADER_END.length),
        );
      } else if (buffered.length > MAX_HEADER_BYTES) {
        finish(undefined, Buffer.alloc(0));
      }
    };
    const onEnd = (): void => finish(undefined, Buffer.alloc(0));
    const finish = (head: string | undefined, rest: Buffer): void => {
      clearTimeout(timer);
      client.off("data", onData);
      client.off("end", onEnd);
      client.pause();
      resolve({ head, rest });
    };
    client.on("data", onData);
    client.on("end", onEnd);
  });
}

function refuse(client: Socket, status: 400 | 403 | 502 | 503, reason: string): void {
  const text = STATUS_CODES[status] ?? "Error";
  const body = `heel: egress refused (${reason})\n`;
  client.end(
    `HTTP/1.1 ${status} ${text}\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}

function tunnel(
  client: Socket,
  early: Buffer,
  address: string,
  port: number,
  timeoutMs: number,
  sockets: Set<Socket>,
): void {
  const upstream = connect({ host: address, port });
  let established = false;
  sockets.add(upstream);
  upstream.setTimeout(timeoutMs, () => upstream.destroy(new Error("connect timeout")));
  upstream.once("connect", () => {
    established = true;
    upstream.setTimeout(0);
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (early.length > 0) upstream.write(early);
    client.pipe(upstream);
    upstream.pipe(client);
    client.resume();
  });
  // The client sees the failure either as a 502 (before the tunnel opened) or as the tunnel closing.
  upstream.on("error", () => {
    if (!established) refuse(client, 502, "upstream_unreachable");
  });
  upstream.on("close", () => {
    sockets.delete(upstream);
    if (established) client.destroy();
  });
  client.on("close", () => upstream.destroy());
}
