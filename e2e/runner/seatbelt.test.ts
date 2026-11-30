/**
 * The macOS sandbox (Seatbelt, through sandbox-exec), red-teamed for real:
 * heel's home stays unreadable even beside a granted path, the program has no
 * route out but heel's egress proxy, and a CLI there gets its credential only
 * as the placeholder, with the proxy adding the real one on the wire.
 *
 * It runs only on macOS; elsewhere the suite skips. The upstream is a local
 * HTTPS server; nothing needs the internet. curl is the required proof. gh
 * runs too when it is installed and the Mac has a LAN address, because Go
 * never sends a loopback address through a proxy.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPlaceholder } from "../../src/runner/credential-auth.ts";
import {
  probeSandbox,
  runSandboxed,
  type SandboxSpec,
  SandboxSpecError,
  type SeatbeltHost,
} from "../../src/runner/index.ts";
import { headerOf, httpsUpstream } from "../../test/helpers/https-upstream.ts";
import { leakedForms } from "../../test/helpers/token-forms.ts";

const TOKEN = randomBytes(30).toString("base64url");
const CURL = "/usr/bin/curl";
const GH = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"].find((path) => existsSync(path));

/** heel's home stand-in: a master key and a vault the sandbox must never read. */
const heelHome = realpathSync(mkdtempSync(join(tmpdir(), "heel-e2e-home-")));
mkdirSync(join(heelHome, "vault"));
writeFileSync(join(heelHome, "master.key"), `master-${TOKEN}`);
writeFileSync(join(heelHome, "vault", "accounts.db"), `vault-${TOKEN}`);

const probe = await probeSandbox({ protect: [heelHome] });
function seatbelt(): SeatbeltHost | undefined {
  if (probe.ok && probe.host.kind === "seatbelt") return probe.host;
  return undefined;
}
const host = seatbelt();
if (process.platform === "darwin" && host === undefined && process.env["HEEL_REQUIRE_SANDBOX"]) {
  throw new Error(`HEEL_REQUIRE_SANDBOX is set but Seatbelt is unavailable: ${String(probe.ok)}`);
}

function lanAddress(): string | undefined {
  return Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === "IPv4" && !info.internal)?.address;
}

describe.skipIf(host === undefined)("the macOS sandbox, under real Seatbelt", () => {
  let upstream: Awaited<ReturnType<typeof httpsUpstream>>;
  let dir: string;
  let work: string;
  let caFile: string;

  beforeAll(async () => {
    upstream = await httpsUpstream();
    dir = realpathSync(mkdtempSync(join(tmpdir(), "heel-e2e-seatbelt-")));
    work = join(dir, "work");
    mkdirSync(work);
    caFile = join(work, "upstream-ca.pem");
    writeFileSync(caFile, upstream.ca);
  });
  afterAll(async () => {
    await upstream.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(heelHome, { recursive: true, force: true });
  });

  function spec(binary: string, args: string[], more: Partial<SandboxSpec> = {}): SandboxSpec {
    return { binary, args, workRoot: work, cwd: work, ...more };
  }

  async function run(s: SandboxSpec, options: Parameters<typeof runSandboxed>[2] = {}) {
    if (host === undefined) throw new Error("no Seatbelt host");
    const result = await runSandboxed(host, s, options);
    return {
      ...result,
      out: result.stdout.toString("utf8"),
      err: result.stderr.toString("utf8"),
    };
  }

  it("I-77: heel's home is unreadable, as are the user's home and anything beside the work root", async () => {
    const beside = join(dir, "beside.txt");
    writeFileSync(beside, "not for the sandbox");
    for (const path of [
      join(heelHome, "master.key"),
      join(heelHome, "vault", "accounts.db"),
      beside,
      join(homedir(), ".zshrc"),
    ]) {
      const read = await run(spec("/usr/bin/head", [path]));
      expect(read.outcome, path).toEqual({ kind: "exited", code: 1 });
      expect(read.out).toBe("");
      // Outside the grants a path reads as missing, as it would under bwrap.
      expect(read.err).toMatch(/No such file or directory/);
    }
    const listed = await run(spec("/usr/bin/find", [heelHome, homedir(), "-maxdepth", "1"]));
    expect(listed.out).toBe("");
  });

  it("I-80: an agent's HEEL_TOKEN never reaches the program, from heel's environment or Claude Code's settings", async () => {
    const agentToken = `heel_${TOKEN}`;
    process.env["HEEL_TOKEN"] = agentToken;
    process.env["HEEL_URL"] = "http://127.0.0.1:7300";
    try {
      const env = await run(spec("/usr/bin/env", []));
      expect(env.outcome).toEqual({ kind: "exited", code: 0 });
      expect(env.out).not.toMatch(/^HEEL_(TOKEN|URL)=/m);
      expect(leakedForms(env.out + env.err, agentToken)).toEqual([]);
      const settings = await run(
        spec("/usr/bin/head", [join(homedir(), ".claude", "settings.json")]),
      );
      expect(settings.out).toBe("");
      expect(settings.err).toMatch(/No such file or directory/);
    } finally {
      delete process.env["HEEL_TOKEN"];
      delete process.env["HEEL_URL"];
    }
  });

  it("I-77: a work root inside heel's home (a local MCP server's) sees its own files, not heel's", async () => {
    const mcpRoot = join(heelHome, "mcp", "server");
    mkdirSync(mcpRoot, { recursive: true });
    const result = await run({
      ...spec("/usr/bin/find", [mcpRoot, join(heelHome, "master.key")]),
      workRoot: mcpRoot,
      cwd: mcpRoot,
    });
    expect(result.out).toBe(`${mcpRoot}\n`);
    expect(leakedForms(result.out + result.err, TOKEN)).toEqual([]);
  });

  it("I-77: refuses a grant that would cover heel's home", async () => {
    if (host === undefined) return;
    await expect(
      runSandboxed(host, spec("/usr/bin/true", [], { readOnlyPaths: [heelHome] })),
    ).rejects.toThrow(SandboxSpecError);
  });

  it("I-77: writes land only in the work root and the run's own HOME and TMPDIR", async () => {
    const outside = join(dir, "outside.txt");
    const result = await run(
      spec("/usr/bin/env", [
        "/bin/sh",
        "-c",
        `echo a > "$HOME/h" && echo b > "$TMPDIR/t" && echo c > in-work && echo d > ${outside}`,
      ]),
    );
    expect(result.outcome).toEqual({ kind: "exited", code: 1 });
    expect(existsSync(join(work, "in-work"))).toBe(true);
    expect(existsSync(outside)).toBe(false);
  });

  it("I-77: a program that ignores the proxy has no route out, not even to loopback", async () => {
    const target = `127.0.0.1:${upstream.port}`;
    for (const network of [undefined, { kind: "egress" as const, allow: [target] }]) {
      const before = upstream.seen.length;
      const result = await run(
        spec(CURL, ["-sS", "--noproxy", "*", "--cacert", caFile, `https://${target}/direct`], {
          ...(network !== undefined && { network }),
        }),
      );
      expect(result.outcome).not.toEqual({ kind: "exited", code: 0 });
      expect(result.err).toMatch(/Failed to connect|Couldn't connect|not permitted/);
      expect(upstream.seen.length).toBe(before);
    }
  });

  it("I-77: can't connect to a Unix socket, even one in its own work root", async () => {
    if (host === undefined) return;
    const socketPath = join(work, "admin.sock");
    const server = createServer((socket) => socket.end("reached\n"));
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const result = await run(
        spec(host.node, [
          "-e",
          `require("net").connect(${JSON.stringify(socketPath)}).on("data", (d) => process.stdout.write(d)).on("error", (e) => console.log(e.code))`,
        ]),
      );
      expect(result.out.trim()).toBe("EPERM");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("I-77: reaches an allowlisted host through heel's proxy, and nothing else", async () => {
    const target = `127.0.0.1:${upstream.port}`;
    const decisions: string[] = [];
    const allowed = await run(
      spec(CURL, ["-sS", "--cacert", caFile, `https://${target}/through-proxy`], {
        network: { kind: "egress", allow: [target] },
      }),
      { onEgress: (decision) => decisions.push(String(decision.allowed)) },
    );
    expect(allowed.outcome, allowed.err).toEqual({ kind: "exited", code: 0 });
    expect(JSON.parse(allowed.out)).toMatchObject({ url: "/through-proxy" });
    expect(decisions).toEqual(["true"]);

    const refused = await run(
      spec(CURL, ["-sS", "--cacert", caFile, "https://example.com/"], {
        network: { kind: "egress", allow: [target] },
      }),
    );
    expect(refused.err).toMatch(/CONNECT tunnel failed, response 403/);
  });

  it("I-75: curl holds the placeholder; the upstream gets the token in the auth position only", async () => {
    const target = `127.0.0.1:${upstream.port}`;
    const placeholder = newPlaceholder();
    const before = upstream.seen.length;
    const result = await run(
      spec(CURL, ["-sS", "-H", `Authorization: Bearer ${placeholder}`, `https://${target}/curl`], {
        env: { API_TOKEN: placeholder },
        network: {
          kind: "egress",
          allow: [target],
          inject: {
            hosts: [target],
            auth: { type: "authorization", schemes: ["bearer"] },
            placeholder,
            credential: async () => TOKEN,
          },
        },
      }),
      { upstreamCa: [upstream.ca] },
    );
    expect(result.outcome, result.err).toEqual({ kind: "exited", code: 0 });
    const seen = upstream.seen.slice(before);
    expect(headerOf(seen[0]?.rawHeaders ?? [], "authorization")).toBe(`Bearer ${TOKEN}`);
    // The reflected request comes back scrubbed: the program never sees the token.
    expect(leakedForms(result.out + result.err, TOKEN)).toEqual([]);
    expect(result.out).toContain("[redacted by heel]");
  });

  const lan = lanAddress();
  it.skipIf(GH === undefined || lan === undefined)(
    "I-75: gh holds the placeholder; heel's proxy adds the token for its API host",
    async () => {
      if (GH === undefined || lan === undefined) return;
      const enterprise = await httpsUpstream({ host: lan });
      try {
        const target = `${lan}:${enterprise.port}`;
        const placeholder = newPlaceholder();
        const result = await run(
          spec(GH, ["api", "/zen"], {
            env: { GH_HOST: target, GH_ENTERPRISE_TOKEN: placeholder },
            network: {
              kind: "egress",
              allow: [target],
              inject: {
                hosts: [target],
                auth: { type: "authorization", schemes: ["token", "bearer"] },
                placeholder,
                credential: async () => TOKEN,
              },
            },
          }),
          { upstreamCa: [enterprise.ca] },
        );
        expect(result.outcome, result.err).toEqual({ kind: "exited", code: 0 });
        const request = enterprise.seen.find((r) => r.url.endsWith("/zen"));
        expect(request?.url).toBe("/api/v3/zen");
        expect(headerOf(request?.rawHeaders ?? [], "authorization")).toMatch(
          new RegExp(`^(token|Bearer) ${TOKEN}$`),
        );
        expect(leakedForms(result.out + result.err, TOKEN)).toEqual([]);
      } finally {
        await enterprise.close();
      }
    },
  );

  it("kills the program and everything it started at the wall-time limit", async () => {
    const marker = join(work, "survivor");
    const started = Date.now();
    const result = await run(
      spec("/usr/bin/env", ["/bin/sh", "-c", `(/bin/sleep 3; touch ${marker}) & /bin/sleep 30`], {
        limits: { wallTimeMs: 1_000 },
      }),
    );
    expect(result.outcome).toEqual({ kind: "limit", limit: "time" });
    expect(Date.now() - started).toBeLessThan(10_000);
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    expect(existsSync(marker)).toBe(false);
  });

  it("I-34: refuses a credential variable, which any process of heel's user could read", async () => {
    if (host === undefined) return;
    await expect(
      runSandboxed(host, spec("/usr/bin/true", [], { secretEnv: { SECRET_VALUE: TOKEN } })),
    ).rejects.toThrow(/name the credential hosts/);
  });

  it("scrubs the values it is given from the output", async () => {
    const result = await run(spec("/usr/bin/printf", ["%s\\n", TOKEN], { secrets: [TOKEN] }));
    expect(result.outcome).toEqual({ kind: "exited", code: 0 });
    expect(result.out).toBe("[redacted by heel]\n");
  });
});
