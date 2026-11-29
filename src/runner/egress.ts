/**
 * Which `host:port` a sandbox may reach through heel's egress proxy
 * (egress-proxy.ts): the allowlist, and the decision on one `CONNECT`.
 *
 * A hostname that resolves to a loopback, private or link-local address is
 * refused even when allowlisted, so a DNS record can't point a CLI at heel's
 * own planes or the host's LAN. An IP literal is reached only when the
 * allowlist names that literal.
 */
import { BlockList, isIP } from "node:net";
import type { Failure } from "../util/result.ts";

export interface EgressTarget {
  /** Lower-cased hostname or IP literal (IPv6 without brackets). */
  readonly host: string;
  readonly port: number;
}

export type EgressDecision =
  | { readonly allowed: true; readonly target: EgressTarget; readonly address: string }
  | {
      readonly allowed: false;
      readonly target?: EgressTarget;
      readonly reason: "bad_request" | "not_allowlisted" | "private_address" | "resolve_failed";
    };

/** The sandbox was started with an allowlist it can't use. */
export class EgressConfigError extends Error {
  override readonly name = "EgressConfigError";
}

const DEFAULT_PORT = 443;

/** Parses allowlist entries, or names the first that isn't `host[:port]`. */
export function parseEgressAllow(
  entries: readonly string[],
): { ok: true; targets: EgressTarget[] } | Failure<"bad_entry"> {
  const targets: EgressTarget[] = [];
  for (const entry of entries) {
    const target = parseHostPort(entry, DEFAULT_PORT);
    if (target === undefined) {
      return {
        ok: false,
        code: "bad_entry",
        message: `bad egress allowlist entry: ${JSON.stringify(entry)}`,
      };
    }
    targets.push(target);
  }
  return { ok: true, targets };
}

export function isAllowlisted(allow: readonly EgressTarget[], target: EgressTarget): boolean {
  return allow.some((entry) => entry.host === target.host && entry.port === target.port);
}

/** The target of a `CONNECT host:port HTTP/1.x` request line; undefined for anything else. */
export function parseConnectRequest(head: string): EgressTarget | undefined {
  const line = head.split("\r\n", 1)[0] ?? "";
  const match = /^CONNECT (\S+) HTTP\/1\.[01]$/.exec(line);
  if (match?.[1] === undefined) return undefined;
  return parseHostPort(match[1], undefined);
}

/**
 * `host:port`, `[v6]:port`, or (with a default port) a bare host. Hostnames
 * must be plain DNS labels; userinfo, paths and percent-encoding are rejected.
 */
export function parseHostPort(
  text: string,
  defaultPort: number | undefined,
): EgressTarget | undefined {
  const bracketed = /^\[([0-9A-Fa-f:.]+)\](?::(\d{1,5}))?$/.exec(text);
  let host: string;
  let portText: string | undefined;
  if (bracketed?.[1] !== undefined) {
    host = bracketed[1];
    portText = bracketed[2];
    if (isIP(host) !== 6) return undefined;
  } else {
    const plain = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(text);
    if (plain?.[1] === undefined) return undefined;
    host = plain[1];
    portText = plain[2];
    if (isIP(host) === 0 && !isHostname(host)) return undefined;
  }
  const port = portOf(portText, defaultPort);
  if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { host: host.toLowerCase(), port };
}

function isHostname(host: string): boolean {
  return (
    host.length <= 253 &&
    host.split(".").every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))
  );
}

// One list per family: a BlockList checks an IPv4 address against its IPv6 rules too, as
// ::ffff:a.b.c.d, so ::ffff:0:0/96 in a shared list would match every IPv4 address.
const NON_PUBLIC_V4 = new BlockList();
for (const [prefix, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  NON_PUBLIC_V4.addSubnet(prefix, bits, "ipv4");
}
const NON_PUBLIC_V6 = new BlockList();
for (const [prefix, bits] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  // 6to4 and Teredo carry an IPv4 address inside, which could be a private one.
  ["2002::", 16],
  ["2001::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  NON_PUBLIC_V6.addSubnet(prefix, bits, "ipv6");
}

/** Loopback, private, link-local, CGNAT, multicast, reserved, and v6 forms that embed v4. */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !NON_PUBLIC_V4.check(address, "ipv4");
    case 6:
      return !NON_PUBLIC_V6.check(address, "ipv6");
    default:
      return false;
  }
}

/**
 * Decides one CONNECT. Pure apart from `resolve`: an allowlisted IP literal
 * is used as is; an allowlisted name must resolve only to public addresses,
 * and the tunnel goes to the first one, so the address checked is the
 * address dialled.
 */
export async function decideEgress(
  allow: readonly EgressTarget[],
  target: EgressTarget | undefined,
  resolve: (host: string) => Promise<readonly string[]>,
): Promise<EgressDecision> {
  if (target === undefined) return { allowed: false, reason: "bad_request" };
  if (!isAllowlisted(allow, target)) return { allowed: false, target, reason: "not_allowlisted" };
  if (isIP(target.host) !== 0) return { allowed: true, target, address: target.host };
  let addresses: readonly string[];
  try {
    addresses = await resolve(target.host);
  } catch {
    return { allowed: false, target, reason: "resolve_failed" };
  }
  const first = addresses[0];
  if (first === undefined) return { allowed: false, target, reason: "resolve_failed" };
  if (!addresses.every(isPublicAddress))
    return { allowed: false, target, reason: "private_address" };
  return { allowed: true, target, address: first };
}

function portOf(text: string | undefined, defaultPort: number | undefined): number | undefined {
  if (text === undefined) return defaultPort;
  return Number(text);
}
