/**
 * The macOS sandbox against paths written in another case, under real
 * Seatbelt. A Mac's disk usually ignores case, and so does Seatbelt: a
 * protected path heel.yaml spells `/private/tmp/CLAUDE-501/…` is the same
 * directory as `/private/tmp/claude-501/…`. heel's own checks must agree, or
 * a work root that contains heel's state passes them, and the sandbox reads
 * the database.
 *
 * It also checks the one network target the profile allows is IPv4 only:
 * heel's proxy listens on 127.0.0.1, so `[::1]` on the proxy's port must
 * stay closed to the sandbox.
 *
 * It runs only on macOS, on a case-insensitive disk; elsewhere it skips.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  probeSandbox,
  runSandboxed,
  type SandboxSpec,
  SandboxSpecError,
  type SeatbeltHost,
} from "../../src/runner/index.ts";
import { seatbeltProfile } from "../../src/runner/seatbelt-profile.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "heel-e2e-seatbelt-case-")));
const heelHome = join(dir, "heelhome");
mkdirSync(heelHome);
writeFileSync(join(heelHome, "heel.db"), "the database");
/** The same directory, spelled in upper case, as a heel.yaml could. */
const miscased = heelHome.toUpperCase();
const caseInsensitive = process.platform === "darwin" && existsSync(miscased);

const probe = await probeSandbox({ protect: [miscased] });
function seatbelt(): SeatbeltHost | undefined {
  if (probe.ok && probe.host.kind === "seatbelt") return probe.host;
  return undefined;
}
const host = seatbelt();
if (process.platform === "darwin" && host === undefined && process.env["HEEL_REQUIRE_SANDBOX"]) {
  throw new Error(`HEEL_REQUIRE_SANDBOX is set but Seatbelt is unavailable: ${String(probe.ok)}`);
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function spec(binary: string, args: string[], more: Partial<SandboxSpec> = {}): SandboxSpec {
  return { binary, args, workRoot: dir, cwd: dir, ...more };
}

describe.skipIf(host === undefined || !caseInsensitive)(
  "the macOS sandbox, with heel's state named in another case",
  () => {
    it("I-77: a work root holding heel's home, named in upper case, is refused", async () => {
      if (host === undefined) return;
      await expect(
        runSandboxed(host, spec("/usr/bin/head", [join(heelHome, "heel.db")])),
      ).rejects.toThrow(SandboxSpecError);
    });

    it("I-77: past the plan, the profile still denies heel's state inside a work root", async () => {
      // The profile alone, as if the plan's check had missed: the deny must win over the work root.
      const profileFile = join(tmpdir(), `heel-e2e-case-${process.pid}.sb`);
      writeFileSync(
        profileFile,
        seatbeltProfile({
          readTrees: [],
          readFiles: ["/usr/bin/head"],
          writeTrees: [],
          workRoot: dir,
          protect: [miscased],
        }),
      );
      try {
        const read = await runRaw(profileFile, ["/usr/bin/head", join(heelHome, "heel.db")]);
        expect(read.stdout).toBe("");
        expect(read.code).not.toBe(0);
      } finally {
        rmSync(profileFile, { force: true });
      }
    });
  },
);

describe.skipIf(host === undefined)("the macOS sandbox's one network target", () => {
  const servers: Server[] = [];
  afterAll(async () => {
    for (const server of servers) await new Promise((resolve) => server.close(resolve));
  });

  it("I-79: the proxy's port is open on 127.0.0.1 and closed on [::1]", async () => {
    const v4 = await countingListener("127.0.0.1", 0);
    servers.push(v4.server);
    const v6 = await countingListener("::1", v4.port).catch(() => undefined);
    if (v6 !== undefined) servers.push(v6.server);
    const profileFile = join(tmpdir(), `heel-e2e-net-${process.pid}.sb`);
    writeFileSync(
      profileFile,
      seatbeltProfile({
        readTrees: [],
        readFiles: ["/usr/bin/curl"],
        writeTrees: [],
        workRoot: dir,
        protect: [],
        proxyPort: v4.port,
      }),
    );
    try {
      const curl = (url: string) =>
        runRaw(profileFile, ["/usr/bin/curl", "--noproxy", "*", "-s", "-m", "5", url]);
      await curl(`http://127.0.0.1:${v4.port}/`);
      expect(v4.connections()).toBe(1);
      if (v6 !== undefined) {
        const refused = await curl(`http://[::1]:${v4.port}/`);
        expect(refused.code).toBe(7);
        expect(v6.connections()).toBe(0);
      }
    } finally {
      rmSync(profileFile, { force: true });
    }
  });
});

async function runRaw(
  profileFile: string,
  argv: string[],
): Promise<{ code: number | null; stdout: string }> {
  const { spawn } = await import("node:child_process");
  const child = spawn("/usr/bin/sandbox-exec", ["-f", profileFile, ...argv], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { code, stdout };
}

async function countingListener(
  hostname: string,
  port: number,
): Promise<{ server: Server; port: number; connections(): number }> {
  let count = 0;
  const server = createServer((socket) => {
    count += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no listener port");
  return { server, port: address.port, connections: () => count };
}
