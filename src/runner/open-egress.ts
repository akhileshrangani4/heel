/**
 * The egress proxy one sandbox on the egress network gets, opened before the
 * program starts and closed after it ends. bwrap reaches it through a Unix
 * socket bind-mounted into the sandbox; Seatbelt through a loopback port its
 * profile names. With credential hosts it gets a CA of its own, whose key
 * never leaves this process.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandboxCa, type SandboxCa, trustBundle } from "./ca.ts";
import { EgressConfigError, parseEgressAllow } from "./egress.ts";
import { startEgressProxy, startLoopbackEgressProxy } from "./egress-proxy.ts";
import type { SandboxRunOptions } from "./run.ts";
import type { SandboxNetwork, SandboxSpec } from "./spec.ts";

export type OpenEgress = (
  | { readonly kind: "socket"; readonly socketPath: string }
  | { readonly kind: "loopback"; readonly port: number }
) & {
  /** The CA bundle the sandbox trusts, when it has credential hosts. */
  readonly trust?: string;
  close(): Promise<void>;
};

/** The egress proxy a sandbox on the egress network needs; none for any other network. */
export async function egressFor(
  spec: SandboxSpec,
  options: SandboxRunOptions,
  listen: OpenEgress["kind"],
): Promise<OpenEgress | undefined> {
  if (spec.network?.kind !== "egress") return undefined;
  if (listen === "loopback") return openLoopbackEgress(spec.network, options);
  return openSocketEgress(spec.network, options);
}

/** The proxy's Unix socket, for bwrap. */
export function egressSocket(egress: OpenEgress | undefined): string | undefined {
  if (egress?.kind === "socket") return egress.socketPath;
  return undefined;
}

/** The proxy's loopback port, for Seatbelt. */
export function egressPort(egress: OpenEgress | undefined): number | undefined {
  if (egress?.kind === "loopback") return egress.port;
  return undefined;
}

type EgressNetwork = Extract<SandboxNetwork, { kind: "egress" }>;

/**
 * The proxy listens in a fresh 0700 directory, so only heel's own uid (and
 * the sandbox it maps) can connect.
 */
async function openSocketEgress(
  network: EgressNetwork,
  options: SandboxRunOptions,
): Promise<OpenEgress> {
  const ca = await caFor(network.inject);
  const dir = await mkdtemp(join(tmpdir(), "heel-egress-"));
  try {
    const proxy = await startEgressProxy({
      socketPath: join(dir, "egress.sock"),
      ...proxyOptions(network, ca, options),
    });
    return {
      kind: "socket",
      socketPath: proxy.socketPath,
      ...(ca !== undefined && { trust: trustBundle(ca.certificate) }),
      async close() {
        await proxy.close();
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * A fresh port on 127.0.0.1, the one destination the sandbox's profile
 * allows. The sandbox always gets a CA bundle: its profile grants no trust
 * service, so programs must verify from a file.
 */
async function openLoopbackEgress(
  network: EgressNetwork,
  options: SandboxRunOptions,
): Promise<OpenEgress> {
  const ca = await caFor(network.inject);
  const proxy = await startLoopbackEgressProxy(proxyOptions(network, ca, options));
  return {
    kind: "loopback",
    port: proxy.port,
    trust: trustBundle(ca?.certificate),
    close: () => proxy.close(),
  };
}

function proxyOptions(
  network: EgressNetwork,
  ca: SandboxCa | undefined,
  options: SandboxRunOptions,
) {
  return {
    allow: network.allow,
    ...(options.onEgress !== undefined && { onDecision: options.onEgress }),
    ...(options.onEgressError !== undefined && { onError: options.onEgressError }),
    ...injection(network.inject, ca, options),
  };
}

type EgressInject = EgressNetwork["inject"];

/** A CA of the sandbox's own, for a network with credential hosts. */
async function caFor(inject: EgressInject): Promise<SandboxCa | undefined> {
  if (inject === undefined) return undefined;
  const hosts = parseEgressAllow(inject.hosts);
  if (!hosts.ok) throw new EgressConfigError(hosts.message);
  return createSandboxCa(hosts.targets.map((target) => target.host));
}

/** With credential hosts, the proxy opens their TLS with the sandbox's CA and adds the credential. */
function injection(inject: EgressInject, ca: SandboxCa | undefined, options: SandboxRunOptions) {
  if (inject === undefined || ca === undefined) return {};
  return {
    inject: {
      hosts: inject.hosts,
      intercept: {
        ca,
        auth: inject.auth,
        placeholder: inject.placeholder,
        credential: inject.credential,
        ...(options.upstreamCa !== undefined && { upstreamCa: options.upstreamCa }),
        ...(options.onCredentialRequest !== undefined && {
          onRequest: options.onCredentialRequest,
        }),
      },
    },
  };
}
