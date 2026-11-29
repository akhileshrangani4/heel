/**
 * One intercepted tunnel (intercept.ts): its options, the context every
 * request on it shares, and the steps each request goes through: the checks
 * and the credential (`prepare`), the upstream dial, the response scrub, and
 * the audit event and refusal heel answers with.
 */
import {
  type ClientRequest,
  type IncomingMessage,
  type ServerResponse,
  STATUS_CODES,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type Socket } from "node:net";
import { Transform } from "node:stream";
import { checkServerIdentity, type PeerCertificate } from "node:tls";
import type { Failure } from "../util/result.ts";
import { hostRoots, type SandboxCa } from "./ca.ts";
import {
  authHeader,
  type CredentialAuth,
  type RewriteRefusal,
  rewriteAuth,
} from "./credential-auth.ts";
import type { EgressTarget } from "./egress.ts";
import { base64Middles, createScrubber, credentialForms } from "./scrub.ts";
import { hostMatches, singleHost } from "./tunnel-headers.ts";

export interface InterceptOptions {
  readonly ca: SandboxCa;
  readonly auth: CredentialAuth;
  readonly placeholder: string;
  /** Read for each request, so a refreshed, revoked or paused credential takes effect at once. */
  readonly credential: () => Promise<string>;
  /** Trust roots for the upstream's certificate; the host's own when absent. Tests only. */
  readonly upstreamCa?: readonly string[];
  readonly connectTimeoutMs: number;
  /** How long a request's headers may take to arrive, from the first byte or the last response. */
  readonly headerTimeoutMs?: number;
  /** How long a tunnel may sit with no traffic either way. */
  readonly idleTimeoutMs?: number;
  /** One event per request heel read inside a tunnel, for audit. */
  readonly onRequest?: (event: InterceptEvent) => void;
}

export interface InterceptEvent {
  readonly target: EgressTarget;
  readonly method: string;
  /** The credential went upstream with this request. */
  readonly injected: boolean;
  /** Why heel answered the request itself instead of forwarding it. */
  readonly refused?: InterceptRefusal;
}

export type InterceptRefusal =
  | RewriteRefusal
  | "host_mismatch"
  | "bad_target"
  | "bad_framing"
  | "unsupported_upgrade"
  | "nested_connect"
  | "credential_unavailable"
  | "upstream_unreachable"
  | "upstream_bad_response";

/** One tunnel's context, shared by every request on it. */
export interface Tunnel {
  readonly target: EgressTarget;
  readonly address: string;
  readonly options: InterceptOptions;
  /** Every socket the proxy owns, so closing it closes the upstream side too. */
  readonly sockets: Set<Socket>;
}

type Prepared =
  | { ok: true; headers: string[]; forms: string[]; injected: boolean; chunked: boolean }
  | (Failure<InterceptRefusal> & { status: 400 | 403 | 503 });

/** The checks every request inside the tunnel passes, then its rewritten headers. */
export async function prepare(req: IncomingMessage, tunnel: Tunnel): Promise<Prepared> {
  const { target, options } = tunnel;
  // Origin-form only: an absolute URL could name a host other than the tunnel's.
  if (!(req.url ?? "").startsWith("/")) {
    return {
      ok: false,
      status: 400,
      code: "bad_target",
      message: "the request names an absolute URL, not a path",
    };
  }
  if (!hostMatches(singleHost(req.rawHeaders), target)) {
    return {
      ok: false,
      status: 403,
      code: "host_mismatch",
      message: "the request's Host isn't the tunnel's host",
    };
  }
  // Node only accepts `chunked` as the last coding; anything layered under it heel won't re-create.
  const encoding = req.headers["transfer-encoding"];
  if (encoding !== undefined && encoding.trim().toLowerCase() !== "chunked") {
    return {
      ok: false,
      status: 400,
      code: "bad_framing",
      message: "the request uses a transfer coding other than chunked",
    };
  }
  let credential: string;
  try {
    credential = await options.credential();
  } catch {
    // Disconnected, revoked, paused, or a refresh that failed: nothing goes upstream.
    return {
      ok: false,
      status: 503,
      code: "credential_unavailable",
      message: "the account's credential isn't available",
    };
  }
  const rewritten = rewriteAuth(req.rawHeaders, options.auth, options.placeholder, credential);
  if (!rewritten.ok) return { ...rewritten, status: 403 };
  const sent = sentAuth(rewritten, options.auth);
  return {
    ok: true,
    headers: rewritten.headers,
    forms: scrubForms(credential, options.auth, sent),
    injected: rewritten.injected,
    chunked: encoding !== undefined,
  };
}

/** The value heel put in the auth position; none when it injected nothing. */
function sentAuth(
  rewritten: { headers: readonly string[]; injected: boolean },
  auth: CredentialAuth,
): string | undefined {
  if (!rewritten.injected) return undefined;
  const name = authHeader(auth);
  const { headers } = rewritten;
  for (let i = 0; i < headers.length; i += 2) {
    if (headers[i]?.toLowerCase() === name) return headers[i + 1];
  }
  return undefined;
}

/**
 * What the response scrub looks for: the credential's predictable forms, its
 * base64 at every byte alignment (an upstream that encodes what it received
 * puts it at an offset the sandbox can steer), and the exact value heel sent,
 * which for basic auth is base64 of a user name the sandbox chose followed by
 * the credential, aligned however that name makes it.
 */
function scrubForms(credential: string, auth: CredentialAuth, sent: string | undefined): string[] {
  const forms = new Set(credentialForms(credential, authType(auth)));
  for (const middle of base64Middles(credential)) forms.add(middle);
  if (sent !== undefined) {
    forms.add(sent);
    const space = sent.indexOf(" ");
    if (space !== -1) forms.add(sent.slice(space + 1));
  }
  return [...forms].filter((form) => form.length >= 4).sort((a, b) => b.length - a.length);
}

export function dial(
  tunnel: Tunnel,
  method: string,
  path: string,
  headers: string[],
): ClientRequest {
  const { target, address, options, sockets } = tunnel;
  const named = isIP(target.host) === 0;
  const requestOptions = {
    // The address the egress decision checked; never resolved again.
    host: address,
    port: target.port,
    ...(named && { servername: target.host }),
    ALPNProtocols: ["http/1.1"],
    agent: false,
    setHost: false,
    rejectUnauthorized: true,
    checkServerIdentity: (_host: string, cert: PeerCertificate) =>
      checkServerIdentity(target.host, cert),
    // The same roots the sandbox trusts for hosts heel tunnels blind.
    ca: upstreamRoots(options.upstreamCa),
    method,
    path,
    headers,
  };
  const upstream = httpsRequest(requestOptions);
  upstream.once("socket", (socket: Socket) => {
    sockets.add(socket);
    // Gives up on an upstream that hasn't finished its TLS handshake in time; a slow answer is fine.
    const timer = setTimeout(
      () => upstream.destroy(new Error("connect timeout")),
      options.connectTimeoutMs,
    );
    socket.once("secureConnect", () => clearTimeout(timer));
    socket.once("close", () => {
      clearTimeout(timer);
      sockets.delete(socket);
    });
  });
  return upstream;
}

function upstreamRoots(upstreamCa: readonly string[] | undefined): string[] {
  if (upstreamCa === undefined) return hostRoots();
  return [...upstreamCa];
}

function authType(auth: CredentialAuth): { type: string } {
  if (auth.type === "authorization" && auth.schemes.includes("basic")) return { type: "basic" };
  return { type: "bearer" };
}

export function scrubbing(forms: readonly string[]): Transform {
  const scrubber = createScrubber(forms);
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      callback(null, scrubber.push(chunk));
    },
    flush(callback) {
      callback(null, scrubber.end());
    },
  });
}

export function report(
  options: InterceptOptions,
  target: EgressTarget,
  method: string,
  refused: InterceptRefusal | undefined,
  injected = false,
): void {
  try {
    options.onRequest?.({
      target,
      method,
      injected,
      ...(refused !== undefined && { refused }),
    });
  } catch {
    // An audit hook that throws must not take a request, or heel, down with it.
  }
}

export function reply(res: ServerResponse, status: number, reason: string): void {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  const body = `heel: request refused (${reason})\n`;
  res.writeHead(status, {
    "Content-Type": "text/plain",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

export function answer(socket: Socket, status: number, reason: string): void {
  if (socket.destroyed) return;
  const body = `heel: request refused (${reason})\n`;
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Error"}\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}
