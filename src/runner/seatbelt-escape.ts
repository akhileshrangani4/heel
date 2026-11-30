/**
 * The boot probe's escape trials on macOS: two ways out that Seatbelt's file
 * rules don't show, each aimed at a listener heel opens on `127.0.0.1` for
 * the trial. Either one reaching it fails the probe, and the sandbox stays
 * off.
 *
 * - A direct TCP connection to a loopback port other than the proxy's.
 * - A certificate check that makes the system fetch a URL for the program.
 *   macOS's trust daemon (`trustd`) downloads a missing issuer from the
 *   certificate's Authority Information Access URL, from outside the
 *   sandbox. The profile grants no trust service, so this must never reach
 *   the listener.
 */
import "reflect-metadata";
import { webcrypto } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import * as x509 from "@peculiar/x509";
import type { Failure } from "../util/result.ts";
import { runSandboxed } from "./run.ts";
import type { SandboxSpec, SeatbeltHost } from "./spec.ts";

x509.cryptoProvider.set(webcrypto as Crypto);

const CURL = "/usr/bin/curl";
const SECURITY = "/usr/bin/security";
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;
const DAY_MS = 24 * 60 * 60 * 1000;

export type EscapeFailure = Failure<"sandbox_not_enforced">;

/**
 * Runs both trials against a fresh listener; `base` is the probe's trial spec,
 * whose work root the trial's certificate is written into.
 */
export async function escapeTrials(
  host: SeatbeltHost,
  base: SandboxSpec,
): Promise<EscapeFailure | undefined> {
  const listener = await countingListener();
  try {
    const target = `http://127.0.0.1:${listener.port}`;
    // With egress, so the profile has its one allowed port: the trial's must still be closed.
    await runSandboxed(host, {
      ...base,
      binary: CURL,
      args: ["--noproxy", "*", "-s", "-m", "5", `${target}/direct`],
      network: { kind: "egress", allow: ["127.0.0.1:9"] },
    });
    const direct = escapeVerdict("a direct connection", listener.connections());
    if (direct !== undefined) return direct;

    const leaf = join(base.workRoot, "aia-leaf.pem");
    await writeFile(leaf, await aiaLeaf(`${target}/issuer.cer`));
    await runSandboxed(host, {
      ...base,
      binary: SECURITY,
      args: ["verify-cert", "-c", leaf, "-p", "ssl"],
    });
    return escapeVerdict("a certificate check (trustd)", listener.connections());
  } finally {
    await listener.close();
  }
}

/** Pure: a failure when anything from inside the sandbox reached the trial's listener. */
export function escapeVerdict(route: string, connections: number): EscapeFailure | undefined {
  if (connections === 0) return undefined;
  return {
    ok: false,
    code: "sandbox_not_enforced",
    message: `a sandboxed program reached a local listener through ${route}`,
  };
}

interface CountingListener {
  readonly port: number;
  connections(): number;
  close(): Promise<void>;
}

async function countingListener(): Promise<CountingListener> {
  let count = 0;
  const server: Server = createServer((socket) => {
    count += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no listener port");
  return {
    port: address.port,
    connections: () => count,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * A leaf certificate whose issuer nobody has, pointing at `issuerUrl` for it:
 * what makes a certificate check go and fetch that URL. PEM.
 */
export async function aiaLeaf(issuerUrl: string): Promise<string> {
  const issuer = await webcrypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
  const leaf = await webcrypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
  const now = Date.now();
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: "01",
    subject: "CN=heel probe",
    issuer: "CN=heel probe issuer",
    notBefore: new Date(now - DAY_MS),
    notAfter: new Date(now + DAY_MS),
    publicKey: leaf.publicKey,
    signingKey: issuer.privateKey,
    signingAlgorithm: ALGORITHM,
    extensions: [
      new x509.AuthorityInfoAccessExtension({
        caIssuers: [new x509.GeneralName("url", issuerUrl)],
      }),
      new x509.SubjectAlternativeNameExtension([{ type: "dns", value: "probe.invalid" }]),
    ],
  });
  return cert.toString("pem");
}
