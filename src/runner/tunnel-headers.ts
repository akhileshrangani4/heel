/**
 * Pure header work for an intercepted tunnel (intercept.ts): the `Host`
 * check, the headers sent upstream, and the response headers sent back with
 * the credential's forms scrubbed.
 */
import { type IncomingHttpHeaders, STATUS_CODES } from "node:http";
import type { EgressTarget } from "./egress.ts";
import { scrubAll } from "./scrub.ts";

/** Pure: whether a `Host` header names the CONNECT target (port 443 may be left out). */
export function hostMatches(host: string | undefined, target: EgressTarget): boolean {
  if (host === undefined) return false;
  const bracketed = /^\[([0-9A-Fa-f:.]+)\](?::(\d{1,5}))?$/.exec(host);
  const plain = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(host);
  const parts = bracketed ?? plain;
  if (parts?.[1] === undefined) return false;
  return parts[1].toLowerCase() === target.host && hostPort(parts[2]) === target.port;
}

/** A Host header without a port means 443. */
function hostPort(text: string | undefined): number {
  if (text === undefined) return 443;
  return Number(text);
}

/** Request headers that belong to one hop and are never forwarded. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "http2-settings",
]);

/**
 * Pure: the headers sent upstream: hop-by-hop ones dropped, identity encoding
 * asked for. `chunked` puts back the framing of a chunked request body: Node
 * decoded it, and without the header it would write the body raw, where the
 * upstream would read whatever it holds as the next request.
 */
export function forwardHeaders(
  rawHeaders: readonly string[],
  upgrade: boolean,
  chunked = false,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i] ?? "";
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower === "accept-encoding") continue;
    out.push(name, rawHeaders[i + 1] ?? "");
  }
  // Bodies heel can read are bodies heel can scrub.
  out.push("Accept-Encoding", "identity");
  if (chunked) out.push("Transfer-Encoding", "chunked");
  if (upgrade) out.push("Connection", "Upgrade", "Upgrade", "websocket");
  return out;
}

/** The one `Host` header's value; undefined when there are none or several. */
export function singleHost(rawHeaders: readonly string[]): string | undefined {
  const hosts: string[] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]?.toLowerCase() === "host") hosts.push(rawHeaders[i + 1] ?? "");
  }
  if (hosts.length === 1) return hosts[0];
  return undefined;
}

/** A final status heel will pass on: informational and out-of-range ones become a 502. */
export function isForwardableStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 200 && status <= 599;
}

export function isIdentity(headers: IncomingHttpHeaders): boolean {
  const encoding = headers["content-encoding"];
  return encoding === undefined || encoding.trim().toLowerCase() === "identity";
}

/** Response headers with hop-by-hop ones dropped and the credential's forms scrubbed. */
export function responseHeaders(
  rawHeaders: readonly string[],
  forms: readonly string[],
  scrubBody: boolean,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i] ?? "";
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower)) continue;
    // A scrubbed body can change length; Node frames it instead.
    if (scrubBody && lower === "content-length") continue;
    out.push(
      name,
      scrubAll(Buffer.from(rawHeaders[i + 1] ?? "", "latin1"), forms).toString("latin1"),
    );
  }
  return out;
}

/**
 * A raw status line and headers, for a socket heel writes to directly. The
 * reason phrase is the standard one, never the upstream's.
 */
export function statusBlock(
  status: number,
  rawHeaders: readonly string[],
  forms: readonly string[],
  upgrade: boolean,
): string {
  const lines = [`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Unknown"}`];
  const headers = responseHeaders(rawHeaders, forms, false);
  for (let i = 0; i < headers.length; i += 2) lines.push(`${headers[i]}: ${headers[i + 1]}`);
  if (upgrade) lines.push("Connection: Upgrade", "Upgrade: websocket");
  else lines.push("Connection: close");
  return `${lines.join("\r\n")}\r\n\r\n`;
}
