/**
 * The macOS sandbox's side doors, red-teamed under real Seatbelt: the trust
 * daemon fetching a certificate's issuer URL for the program (from outside
 * the sandbox, with or without network), Homebrew's configs, heel's state
 * outside its home, and heel's own secrets in its environment.
 *
 * It runs only on macOS; elsewhere the suite skips. Nothing needs the
 * internet: the fetch target is a listener on 127.0.0.1.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  probeSandbox,
  runSandboxed,
  type SandboxSpec,
  type SeatbeltHost,
} from "../../src/runner/index.ts";
import { aiaLeaf } from "../../src/runner/seatbelt-escape.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "heel-e2e-seatbelt-escape-")));
const heelHome = join(dir, "home");
mkdirSync(heelHome);
/** heel.yaml can put the database and the master key anywhere. */
const database = join(dir, "elsewhere", "heel.db");
const keyFile = join(dir, "keys", "master.key");

const probe = await probeSandbox({ protect: [heelHome, database, keyFile] });
function seatbelt(): SeatbeltHost | undefined {
  if (probe.ok && probe.host.kind === "seatbelt") return probe.host;
  return undefined;
}
const host = seatbelt();
if (process.platform === "darwin" && host === undefined && process.env["HEEL_REQUIRE_SANDBOX"]) {
  throw new Error(`HEEL_REQUIRE_SANDBOX is set but Seatbelt is unavailable: ${String(probe.ok)}`);
}

describe.skipIf(host === undefined)("the macOS sandbox's side doors, under real Seatbelt", () => {
  const work = join(dir, "work");
  let listener: Server;
  let port = 0;
  let connections = 0;

  beforeAll(async () => {
    mkdirSync(work);
    mkdirSync(join(dir, "elsewhere"));
    mkdirSync(join(dir, "keys"));
    writeFileSync(database, "the database");
    writeFileSync(keyFile, "the master key");
    listener = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const address = listener.address();
    if (address !== null && typeof address === "object") port = address.port;
  });
  afterAll(async () => {
    await new Promise((resolve) => listener.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  function spec(binary: string, args: string[], more: Partial<SandboxSpec> = {}): SandboxSpec {
    return { binary, args, workRoot: work, cwd: work, ...more };
  }

  async function run(s: SandboxSpec) {
    if (host === undefined) throw new Error("no Seatbelt host");
    const result = await runSandboxed(host, s);
    return { ...result, out: result.stdout.toString("utf8"), err: result.stderr.toString("utf8") };
  }

  it("I-79: a certificate check can't make trustd fetch its issuer URL, with or without egress", async () => {
    const leaf = join(work, "leaf.pem");
    writeFileSync(leaf, await aiaLeaf(`http://127.0.0.1:${port}/exfil.cer`));
    const networks = [undefined, { kind: "egress" as const, allow: ["example.com"] }];
    for (const network of networks) {
      const before = connections;
      await run(
        spec("/usr/bin/security", ["verify-cert", "-c", leaf, "-p", "ssl"], {
          ...(network !== undefined && { network }),
        }),
      );
      expect(connections).toBe(before);
    }
  });

  it("I-79: the boot probe that turned the sandbox on ran the trustd and direct-connection trials", () => {
    expect(probe.ok).toBe(true);
  });

  it("I-77: heel's state outside its home is unreadable, like its home", async () => {
    for (const path of [database, keyFile]) {
      const read = await run(spec("/usr/bin/head", [path]));
      expect(read.outcome, path).toEqual({ kind: "exited", code: 1 });
      expect(read.out).toBe("");
      expect(read.err).toMatch(/No such file or directory/);
    }
  });

  it("I-77: Homebrew's etc and var read as missing; its programs still run", async () => {
    const prefixes = ["/opt/homebrew", "/usr/local"].filter((prefix) =>
      existsSync(join(prefix, "etc")),
    );
    for (const prefix of prefixes) {
      const listed = await run(
        spec("/usr/bin/find", [join(prefix, "etc"), join(prefix, "var"), "-maxdepth", "1"]),
      );
      expect(listed.out, prefix).toBe("");
      expect(listed.err).toMatch(/No such file or directory/);
    }
    const brew = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"].find((path) => existsSync(path));
    if (brew !== undefined) {
      const version = await run(spec(brew, ["--version"]));
      expect(version.outcome, version.err).toEqual({ kind: "exited", code: 0 });
    }
  });

  it("I-78: the probe keeps the sandbox off while heel's environment holds its master key", async () => {
    const withKey = await probeSandbox({
      protect: [heelHome],
      environment: { HEEL_MASTER_KEY: "a-key" },
    });
    expect(withKey).toMatchObject({ ok: false, code: "secret_in_environment" });
    if (!withKey.ok) expect(withKey.message).toContain("vault.key_file");
  });
});
