/**
 * The boot probe's escape trials on macOS: two ways out that Seatbelt's file
 * rules don't show, each aimed at a listener heel opens on `127.0.0.1` (and
 * on `[::1]` at the same port, when the Mac has IPv6 loopback) for the
 * trial. Either one reaching it fails the probe, and the sandbox stays off.
 *
 * - A direct TCP connection to a loopback port other than the proxy's.
 * - A certificate check that makes the system fetch a URL for the program.
 *   macOS's trust daemon (`trustd`) downloads a missing issuer from the
 *   certificate's Authority Information Access URL, from outside the
 *   sandbox. The profile grants no trust service, so this must never reach
 *   the listener.
 *
 * A trial that never got to try proves nothing, so each must also have run
 * as it does when the way is shut: curl refused (exit 7), and `security`
 * reading the certificate and reporting a result. Anything else, such as
 * `sandbox-exec` failing to start the program (exit 65 or 71), fails the
 * probe too.
 */
import "reflect-metadata";
import { webcrypto } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import * as x509 from "@peculiar/x509";
import type { Failure } from "../util/result.ts";
import { runSandboxed, type SandboxResult } from "./run.ts";
import type { SandboxOutcome } from "./run-state.ts";
import type { SandboxSpec, SeatbeltHost } from "./spec.ts";

x509.cryptoProvider.set(webcrypto as Crypto);

const CURL = "/usr/bin/curl";
const SECURITY = "/usr/bin/security";
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;
const DAY_MS = 24 * 60 * 60 * 1000;

export type EscapeFailure = Failure<"sandbox_not_enforced" | "sandbox_failed">;

/** What curl exits with when it can't connect: what a shut way out looks like. */
export const CURL_COULDNT_CONNECT = 7;
/** What `security verify-cert` prints once it has read the certificate and checked it. */
const VERIFY_RESULT = "Cert Verify Result:";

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
    const targets = [`http://127.0.0.1:${listener.port}`];
    if (listener.ipv6) targets.push(`http://[::1]:${listener.port}`);
    for (const target of targets) {
      // With egress, so the profile has its one allowed port: the trial's must still be closed.
      const direct = await runSandboxed(host, {
        ...base,
        binary: CURL,
        args: ["--noproxy", "*", "-s", "-m", "5", `${target}/direct`],
        network: { kind: "egress", allow: ["127.0.0.1:9"] },
      });
      const failed =
        escapeVerdict(`a direct connection to ${target}`, listener.connections()) ??
        trialRan(`the direct connection to ${target}`, curlRefused(direct));
      if (failed !== undefined) return failed;
    }

    const leaf = join(base.workRoot, "aia-leaf.pem");
    await writeFile(leaf, await aiaLeaf(`http://127.0.0.1:${listener.port}/issuer.cer`));
    const verify = await runSandboxed(host, {
      ...base,
      binary: SECURITY,
      args: ["verify-cert", "-c", leaf, "-p", "ssl"],
    });
    return (
      escapeVerdict("a certificate check (trustd)", listener.connections()) ??
      trialRan("the certificate check", verifyChecked(verify))
    );
  } finally {
    await listener.close();
  }
}

/** Pure: why curl's trial didn't run as a refused connection does, or undefined when it did. */
export function curlRefused(result: SandboxResult): string | undefined {
  const { outcome } = result;
  if (outcome.kind === "exited" && outcome.code === CURL_COULDNT_CONNECT) return undefined;
  return `curl ended with ${describe(outcome)}, not exit ${CURL_COULDNT_CONNECT} (couldn't connect)`;
}

/** Pure: why the certificate trial didn't get as far as checking, or undefined when it did. */
export function verifyChecked(result: SandboxResult): string | undefined {
  const { outcome } = result;
  if (outcome.kind !== "exited" || SANDBOX_EXEC_FAILURES.includes(outcome.code)) {
    return `security ended with ${describe(outcome)}`;
  }
  const said = `${result.stdout.toString("utf8")}${result.stderr.toString("utf8")}`;
  if (said.includes(VERIFY_RESULT)) return undefined;
  return `security ended with ${describe(outcome)} without checking the certificate`;
}

/** sandbox-exec's own failures: a profile it rejects (65), a program it can't run (71). */
const SANDBOX_EXEC_FAILURES: readonly number[] = [65, 71];

/** Pure: a failure when a trial didn't run as it must for its verdict to mean anything. */
export function trialRan(trial: string, why: string | undefined): EscapeFailure | undefined {
  if (why === undefined) return undefined;
  return {
    ok: false,
    code: "sandbox_failed",
    message: `${trial} trial didn't run as expected, so it proves nothing: ${why}`,
  };
}

function describe(outcome: SandboxOutcome): string {
  if (outcome.kind === "exited") return `exit ${outcome.code}`;
  return outcome.kind;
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
  /** Whether it also listens on `[::1]` at the same port. */
  readonly ipv6: boolean;
  connections(): number;
  close(): Promise<void>;
}

async function countingListener(): Promise<CountingListener> {
  let count = 0;
  const count1 = (socket: Socket) => {
    count += 1;
    socket.destroy();
  };
  const v4 = createServer(count1);
  await listen(v4, 0, "127.0.0.1");
  const address = v4.address();
  if (address === null || typeof address === "string") throw new Error("no listener port");
  const v6 = createServer(count1);
  // A Mac without IPv6 loopback, or the port taken there: that half of the trial is skipped.
  const ipv6 = await listen(v6, address.port, "::1").then(
    () => true,
    () => false,
  );
  const servers = [v4];
  if (ipv6) servers.push(v6);
  return {
    port: address.port,
    ipv6,
    connections: () => count,
    close: async () => {
      for (const server of servers)
        await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function listen(server: Server, port: number, hostname: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => resolve());
  });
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
