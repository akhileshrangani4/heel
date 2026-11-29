/**
 * The sandboxed program's network: only allowlisted hosts, only through
 * heel's proxy, under real bubblewrap. The targets are local echo servers on
 * IP literals, so nothing needs the internet. Setup is in sandbox-harness.ts.
 */
import { createServer, type Server } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type EgressDecision, runSandboxed } from "../../src/runner/index.ts";
import { fakeCli, host, report, requireHost } from "./sandbox-harness.ts";

/** A TCP server on host loopback that echoes what it receives. */
async function echoServer(): Promise<{ port: number; server: Server }> {
  const server = createServer((socket) => socket.pipe(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no echo port");
  return { port: address.port, server };
}

describe.skipIf(host === undefined)("sandbox runner under real bubblewrap", () => {
  describe("egress", () => {
    let allowed: { port: number; server: Server };
    let other: { port: number; server: Server };
    beforeAll(async () => {
      allowed = await echoServer();
      other = await echoServer();
    });
    afterAll(() => {
      allowed.server.close();
      other.server.close();
    });

    async function viaProxy(
      target: string,
      allow: readonly string[],
    ): Promise<{ seen: Record<string, unknown>; decisions: EgressDecision[] }> {
      const decisions: EgressDecision[] = [];
      const result = await runSandboxed(
        requireHost(),
        fakeCli(["via-proxy", target], { network: { kind: "egress", allow } }),
        { onEgress: (decision) => decisions.push(decision) },
      );
      return { seen: report(result), decisions };
    }

    it("reaches an allowlisted host through heel's proxy", async () => {
      const target = `127.0.0.1:${allowed.port}`;
      const { seen, decisions } = await viaProxy(target, [target]);
      expect(seen).toEqual({ status: "HTTP/1.1 200 Connection Established", echoed: "ping\n" });
      expect(decisions).toEqual([
        {
          allowed: true,
          target: { host: "127.0.0.1", port: allowed.port },
          address: "127.0.0.1",
        },
      ]);
    });

    it("refuses a host outside the allowlist", async () => {
      const { seen, decisions } = await viaProxy(`127.0.0.1:${other.port}`, [
        `127.0.0.1:${allowed.port}`,
      ]);
      expect(seen["status"]).toBe("HTTP/1.1 403 Forbidden");
      expect(decisions).toMatchObject([{ allowed: false, reason: "not_allowlisted" }]);
    });

    it("refuses an allowlisted name that resolves to a private address", async () => {
      const target = `localhost:${allowed.port}`;
      const { seen, decisions } = await viaProxy(target, [target]);
      expect(seen["status"]).toBe("HTTP/1.1 403 Forbidden");
      expect(decisions).toMatchObject([{ allowed: false, reason: "private_address" }]);
    });

    it("gives a program that ignores the proxy no route out", async () => {
      const network = { kind: "egress", allow: [`127.0.0.1:${allowed.port}`] } as const;
      // The echo server listens on the host's loopback; the sandbox has its own.
      const loopback = report(
        await runSandboxed(
          requireHost(),
          fakeCli(["direct", "127.0.0.1", String(allowed.port)], { network }),
        ),
      );
      expect(loopback).toEqual({ result: "ECONNREFUSED" });
      const internet = report(
        await runSandboxed(requireHost(), fakeCli(["direct", "1.1.1.1", "443"], { network })),
      );
      expect(internet).toEqual({ result: "ENETUNREACH" });
    });

    it("has no network at all when egress is off", async () => {
      const seen = report(await runSandboxed(requireHost(), fakeCli(["direct", "1.1.1.1", "443"])));
      expect(seen).toEqual({ result: "ENETUNREACH" });
      const env = report(await runSandboxed(requireHost(), fakeCli(["inspect", "GH_TOKEN"])))[
        "env"
      ] as Record<string, string>;
      expect(env["HTTPS_PROXY"]).toBeUndefined();
    });
  });
});
