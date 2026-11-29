/**
 * Credential injection at heel's egress proxy. The sandbox never holds the
 * credential: the program gets an inert placeholder, and for the hosts the
 * credential is meant for, the proxy terminates TLS with the sandbox's own CA,
 * reads each HTTP/1.1 request, and puts the real credential in the one place it
 * belongs.
 *
 * The rules, each of which closes a way to get the credential back out:
 *
 * - Only the auth position is rewritten: the `Authorization` header (bearer,
 *   token or basic) or one named header. The placeholder anywhere else (the
 *   body, the query, another header) goes upstream unchanged, so a server
 *   that reflects a request can't be made to reflect the credential.
 * - That header must be absent or carry exactly the placeholder. Any other
 *   value is refused (`credential_mismatch`): it is not heel's to pass on,
 *   and a request with two of them is ambiguous.
 * - An absent header is forwarded without a credential; heel never adds one
 *   the program didn't ask for.
 * - `Host` must name the CONNECT target, and the request target must be a
 *   path, so one tunnel can't address another host.
 * - The upstream dial goes to the address the egress decision checked, and
 *   its TLS certificate is verified for the target host.
 * - HTTP/1.1 only: ALPN offers nothing else, and h2c upgrades and nested
 *   CONNECTs are refused. A websocket upgrade is rewritten like any request,
 *   then piped.
 * - Responses are scrubbed of the credential's predictable forms, headers
 *   always and bodies when they arrive unencoded (heel asks for identity).
 */
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
  STATUS_CODES,
} from "node:http";
import type { Socket } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import type { EgressTarget } from "./egress.ts";
import {
  answer,
  dial,
  type InterceptOptions,
  prepare,
  reply,
  report,
  scrubbing,
  type Tunnel,
} from "./tunnel.ts";
import {
  forwardHeaders,
  isForwardableStatus,
  isIdentity,
  responseHeaders,
  statusBlock,
} from "./tunnel-headers.ts";

/** Defaults for the deadlines a sandboxed client gets inside a tunnel. */
const HEADER_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 120_000;

/**
 * Takes over a CONNECT tunnel to a credential host: answers it, terminates
 * TLS with a leaf from the sandbox CA, and serves HTTP/1.1 on it, forwarding
 * each request to `address` once its credential is in place.
 *
 * The http server here never listens, so Node's own header and request
 * timeouts never run: the deadlines are heel's.
 */
export async function intercept(
  client: Socket,
  target: EgressTarget,
  address: string,
  options: InterceptOptions,
  sockets: Set<Socket>,
): Promise<void> {
  const leaf = await options.ca.leaf(target.host);
  const tunnelContext: Tunnel = { target, address, options, sockets };
  const headerTimeoutMs = options.headerTimeoutMs ?? HEADER_TIMEOUT_MS;
  const deadlines = new WeakMap<Socket, NodeJS.Timeout>();
  const arm = (socket: Socket): void => {
    clearTimeout(deadlines.get(socket));
    deadlines.set(
      socket,
      setTimeout(() => socket.destroy(), headerTimeoutMs),
    );
  };
  const disarm = (socket: Socket): void => clearTimeout(deadlines.get(socket));

  const http = createHttpServer({ requireHostHeader: true, joinDuplicateHeaders: false });
  http.on("request", (req: IncomingMessage, res: ServerResponse) => {
    disarm(req.socket);
    // The next request on a kept-alive connection gets its own deadline.
    res.once("finish", () => arm(req.socket));
    handleRequest(req, res, tunnelContext).catch(() => res.destroy());
  });
  http.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
    disarm(socket);
    handleUpgrade(req, socket, head, tunnelContext).catch(() => socket.destroy());
  });
  // A CONNECT inside the tunnel would open a tunnel heel can't see into.
  http.on("connect", (req: IncomingMessage, socket: Socket) => {
    disarm(socket);
    report(options, target, req.method ?? "CONNECT", "nested_connect");
    answer(socket, 405, "nested_connect");
  });
  // Anything Node's parser can't read as HTTP/1.x, including an HTTP/2 preface.
  http.on("clientError", (_error: Error, socket: Socket) => answer(socket, 400, "bad_request"));

  const tls = createTlsServer({
    cert: leaf.cert,
    key: leaf.key,
    ALPNProtocols: ["http/1.1"],
    minVersion: "TLSv1.2",
  });
  tls.on("secureConnection", (secure) => {
    // The http server drops its own listeners on an upgrade or a CONNECT; a reset must not go unhandled.
    secure.on("error", () => secure.destroy());
    secure.setTimeout(options.idleTimeoutMs ?? IDLE_TIMEOUT_MS, () => secure.destroy());
    sockets.add(secure);
    secure.on("close", () => {
      disarm(secure);
      sockets.delete(secure);
    });
    arm(secure);
    http.emit("connection", secure);
  });
  // A client that offers only h2, or doesn't trust the CA, never gets a request through.
  tls.on("tlsClientError", () => client.destroy());

  client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  tls.emit("connection", client);
  client.resume();
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  tunnel: Tunnel,
): Promise<void> {
  const { target, options } = tunnel;
  const method = req.method ?? "GET";
  // Registered before the credential is read: a client gone by then gets nothing sent on its behalf.
  let gone = false;
  res.once("close", () => {
    gone = true;
  });
  const prepared = await prepare(req, tunnel);
  if (gone) return;
  if (!prepared.ok) {
    report(options, target, method, prepared.reason);
    req.resume();
    reply(res, prepared.status, prepared.reason);
    return;
  }
  const { headers, forms, injected, chunked } = prepared;
  const upstream = dial(tunnel, method, req.url ?? "/", forwardHeaders(headers, false, chunked));
  upstream.on("error", () => {
    if (!res.headersSent) {
      report(options, target, method, "upstream_unreachable");
      reply(res, 502, "upstream_unreachable");
    } else {
      res.destroy();
    }
  });
  upstream.on("response", (response) => {
    // Nothing thrown here may escape: this listener runs outside any promise heel awaits.
    try {
      const status = response.statusCode ?? 0;
      if (!isForwardableStatus(status)) {
        response.resume();
        upstream.destroy();
        report(options, target, method, "upstream_bad_response");
        reply(res, 502, "upstream_bad_response");
        return;
      }
      report(options, target, method, undefined, injected);
      const scrubBody = method !== "HEAD" && isIdentity(response.headers);
      res.writeHead(
        status,
        STATUS_CODES[status] ?? "Unknown",
        responseHeaders(response.rawHeaders, forms, scrubBody),
      );
      response.on("error", () => res.destroy());
      if (scrubBody) response.pipe(scrubbing(forms)).pipe(res);
      else response.pipe(res);
    } catch {
      upstream.destroy();
      res.destroy();
    }
  });
  res.once("close", () => upstream.destroy());
  req.pipe(upstream);
}

async function handleUpgrade(
  req: IncomingMessage,
  socket: Socket,
  head: Buffer,
  tunnel: Tunnel,
): Promise<void> {
  const { target, options } = tunnel;
  const method = req.method ?? "GET";
  let gone = false;
  socket.once("close", () => {
    gone = true;
  });
  if ((req.headers.upgrade ?? "").toLowerCase() !== "websocket") {
    // h2c, or anything else that would change the protocol under heel.
    report(options, target, method, "unsupported_upgrade");
    answer(socket, 400, "unsupported_upgrade");
    return;
  }
  // An upgrade carries no body; one that claims to would leave bytes heel didn't frame.
  if (
    req.headers["transfer-encoding"] !== undefined ||
    Number(req.headers["content-length"] ?? 0) > 0
  ) {
    report(options, target, method, "bad_framing");
    answer(socket, 400, "bad_framing");
    return;
  }
  const prepared = await prepare(req, tunnel);
  if (gone) return;
  if (!prepared.ok) {
    report(options, target, method, prepared.reason);
    answer(socket, prepared.status, prepared.reason);
    return;
  }
  const { headers, forms, injected } = prepared;
  const upstream = dial(tunnel, method, req.url ?? "/", forwardHeaders(headers, true));
  socket.once("close", () => upstream.destroy());
  upstream.on("error", () => {
    report(options, target, method, "upstream_unreachable");
    answer(socket, 502, "upstream_unreachable");
  });
  // The upstream refused the upgrade: pass its answer back and end.
  upstream.on("response", (response) => {
    try {
      const status = response.statusCode ?? 0;
      if (!isForwardableStatus(status)) {
        response.resume();
        upstream.destroy();
        report(options, target, method, "upstream_bad_response");
        answer(socket, 502, "upstream_bad_response");
        return;
      }
      report(options, target, method, undefined, injected);
      socket.write(statusBlock(status, response.rawHeaders, forms, false));
      response.on("error", () => socket.destroy());
      response.pipe(scrubbing(forms)).pipe(socket);
    } catch {
      upstream.destroy();
      socket.destroy();
    }
  });
  upstream.on("upgrade", (response, upstreamSocket: Socket, upstreamHead: Buffer) => {
    try {
      tunnel.sockets.add(upstreamSocket);
      upstreamSocket.on("error", () => socket.destroy());
      upstreamSocket.on("close", () => {
        tunnel.sockets.delete(upstreamSocket);
        socket.destroy();
      });
      socket.on("error", () => upstreamSocket.destroy());
      socket.on("close", () => upstreamSocket.destroy());
      report(options, target, method, undefined, injected);
      socket.write(statusBlock(101, response.rawHeaders, forms, true));
      if (upstreamHead.length > 0) socket.write(upstreamHead);
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    } catch {
      upstreamSocket.destroy();
      socket.destroy();
    }
  });
  upstream.end();
}
