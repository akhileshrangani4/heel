import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentHostnameFor,
  cloudflaredConfig,
  isHostname,
  sameParent,
  setUpCloudflare,
} from "../../src/cli/cloudflare.ts";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { loadConfig } from "../../src/config/load.ts";
import { tempDir } from "../helpers/store.ts";

/**
 * Roadmap 2.7, part 2: a Cloudflare named tunnel on the owner's domain, whose
 * address never changes, so the passkey keeps working.
 */

const TUNNEL_ID = "6ff42ae2-765d-4adf-8112-31c55c1551ef";

function fakeCloudflared(
  overrides: { version?: number; create?: { code: number; output: string; stdout?: string } } = {},
) {
  const calls: string[][] = [];
  const exec: NonNullable<CliIo["exec"]> = async (command, args) => {
    calls.push([command, ...args]);
    if (args[0] === "--version")
      return { code: overrides.version ?? 0, output: "cloudflared version 2026.3.0" };
    if (args[1] === "create") {
      return (
        overrides.create ?? {
          code: 0,
          output: JSON.stringify({ id: TUNNEL_ID, name: "heel-abc123" }),
        }
      );
    }
    return { code: 0, output: "" };
  };
  return { exec, calls };
}

const PORTS = { agent: 7300, human: 7301 };

/** A cloudflared login certificate's stand-in: heel only checks the file is there. */
function fakeCert(): string {
  const path = join(tempDir("heel-cf-cert-"), "cert.pem");
  writeFileSync(path, "not a real certificate\n");
  return path;
}

describe("approving through a Cloudflare tunnel (2.7)", () => {
  it("names the agent plane as a sibling hostname the free certificate covers", () => {
    expect(agentHostnameFor("heel.example.com")).toBe("heel-agents.example.com");
    expect(isHostname("heel.example.com")).toBe(true);
    expect(isHostname("heel")).toBe(false);
    expect(isHostname("heel.example.com/path")).toBe(false);
  });

  it("creates the tunnel, routes both hostnames, and writes a config for both planes only", async () => {
    const { exec, calls } = fakeCloudflared();
    const set = await setUpCloudflare(exec, {
      home: "/heel",
      hostname: "heel.example.com",
      agentHostname: "heel-agents.example.com",
      loggedIn: true,
      suffix: "abc123",
    });
    expect(set).toEqual({
      ok: true,
      tunnelId: TUNNEL_ID,
      credentialsFile: "/heel/cloudflared/heel-abc123.json",
    });
    expect(calls.slice(1)).toEqual([
      [
        "cloudflared",
        "tunnel",
        "create",
        "--output",
        "json",
        "--credentials-file",
        "/heel/cloudflared/heel-abc123.json",
        "heel-abc123",
      ],
      ["cloudflared", "tunnel", "route", "dns", TUNNEL_ID, "heel.example.com"],
      ["cloudflared", "tunnel", "route", "dns", TUNNEL_ID, "heel-agents.example.com"],
    ]);
    if (!set.ok) throw new Error(set.message);
    const hostnames = { hostname: "heel.example.com", agentHostname: "heel-agents.example.com" };
    // The same bytes heel has always written, so a setup from before reruns as kept.
    expect(cloudflaredConfig({ ...set, ...hostnames, ports: PORTS })).toBe(
      `# Written by heel init --approve-from cloudflare. heel runs this tunnel itself.\ntunnel: ${TUNNEL_ID}\ncredentials-file: "/heel/cloudflared/heel-abc123.json"\ningress:\n  - hostname: heel.example.com\n    service: http://127.0.0.1:7301\n  - hostname: heel-agents.example.com\n    service: http://127.0.0.1:7300\n  - service: http_status:404\n`,
    );
  });

  it("reads the tunnel's id from stdout when cloudflared also logs to stderr (#370)", async () => {
    const json = JSON.stringify({ id: TUNNEL_ID, name: "heel-abc123" });
    const log = "2026-12-01T02:20:00Z INF Writing tunnel credentials\n";
    const { exec, calls } = fakeCloudflared({
      create: { code: 0, output: `${json}${log}`, stdout: json },
    });
    const set = await setUpCloudflare(exec, {
      home: "/heel",
      hostname: "heel.example.com",
      agentHostname: "heel-agents.example.com",
      loggedIn: true,
      suffix: "abc123",
    });
    expect(set.ok).toBe(true);
    expect(calls.at(-1)).toEqual([
      "cloudflared",
      "tunnel",
      "route",
      "dns",
      TUNNEL_ID,
      "heel-agents.example.com",
    ]);
  });

  it("says what to do when cloudflared is missing or not signed in", async () => {
    const problem = async (version: number, loggedIn: boolean) => {
      const set = await setUpCloudflare(fakeCloudflared({ version }).exec, {
        home: "/heel",
        hostname: "heel.example.com",
        agentHostname: "heel-agents.example.com",
        loggedIn,
        suffix: "x",
      });
      if (set.ok) return "";
      return set.message;
    };
    expect(await problem(127, true)).toMatch(/isn't installed/);
    expect(await problem(0, false)).toMatch(/cloudflared tunnel login/);
  });

  it("with --agent-hostname, heel init writes the tunnel config and both addresses, and heel loads them", async () => {
    const home = join(tempDir("heel-init-cf-"), "home");
    let stdout = "";
    let stderr = "";
    const io: CliIo = {
      env: { HEEL_HOME: home, TUNNEL_ORIGIN_CERT: fakeCert() },
      stdin: (async function* () {})(),
      stdout: { write: (t) => (stdout += t) },
      stderr: { write: (t) => (stderr += t) },
      exec: fakeCloudflared().exec,
    };
    expect(await main(["init", "--yes", "--approve-from", "cloudflare"], io)).toBe(EXIT.usage);
    stderr = "";
    const cloudflare = ["--approve-from", "cloudflare", "--hostname", "Heel.Example.com"];
    const agents = ["--agent-hostname", "heel-agents.example.com"];
    expect(await main(["init", "--yes", ...cloudflare, ...agents], io)).toBe(EXIT.ok);
    expect(stderr).not.toMatch(/heel:/);
    expect(stdout).toMatch(/Approve +https:\/\/heel\.example\.com\n/);
    expect(stdout).toMatch(/Agents +https:\/\/heel-agents\.example\.com\/mcp\n/);
    expect(readFileSync(join(home, "cloudflared.yml"), "utf8")).toContain(
      "hostname: heel-agents.example.com",
    );
    const loaded = loadConfig({ file: join(home, "heel.yaml"), home, explicit: true });
    if (!loaded.ok) throw new Error(loaded.message);
    const config = loaded.config;
    expect(String(config.publicUrl)).toBe("https://heel.example.com/");
    expect(String(config.agentPublicUrl)).toBe("https://heel-agents.example.com/");
    expect(config.tunnel.cloudflare?.config).toBe(join(home, "cloudflared.yml"));
  });

  it("creates no tunnel when heel.yaml already has another address", async () => {
    const home = join(tempDir("heel-init-cf-"), "home");
    let stderr = "";
    const cloudflared = fakeCloudflared();
    const io: CliIo = {
      env: { HEEL_HOME: home, TUNNEL_ORIGIN_CERT: fakeCert() },
      stdin: (async function* () {})(),
      stdout: { write: () => {} },
      stderr: { write: (t) => (stderr += t) },
      exec: cloudflared.exec,
    };
    expect(await main(["init", "--yes"], io)).toBe(EXIT.ok);
    writeFileSync(join(home, "heel.yaml"), "public_url: https://elsewhere.example.com\n");
    expect(
      await main(
        ["init", "--yes", "--approve-from", "cloudflare", "--hostname", "heel.example.com"],
        io,
      ),
    ).toBe(EXIT.failed);
    expect(stderr).toMatch(/already has public_url/);
    expect(cloudflared.calls.some((c) => c[1] === "create")).toBe(false);
  });

  it("won't put the agent plane on another domain, and checks Cloudflare routed the name asked for", async () => {
    expect(agentHostnameFor("example.com")).toBeNull();
    expect(sameParent("heel.example.com", "heel-agents.example.com")).toBe(true);
    expect(sameParent("heel.example.com", "agents.other.com")).toBe(false);
    const io: CliIo = {
      env: { HEEL_HOME: join(tempDir("heel-init-cf-"), "home"), TUNNEL_ORIGIN_CERT: fakeCert() },
      stdin: (async function* () {})(),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
      exec: fakeCloudflared().exec,
    };
    expect(
      await main(
        ["init", "--yes", "--approve-from", "cloudflare", "--hostname", "example.com"],
        io,
      ),
    ).toBe(EXIT.usage);
    expect(
      await main(
        [
          "init",
          "--yes",
          "--approve-from",
          "cloudflare",
          "--hostname",
          "heel.example.com",
          "--agent-hostname",
          "agents.evil.com",
        ],
        io,
      ),
    ).toBe(EXIT.usage);
    expect(
      await main(
        ["init", "--yes", "--approve-from", "tailscale", "--hostname", "heel.example.com"],
        io,
      ),
    ).toBe(EXIT.usage);
  });

  it("removes the tunnel it made when routing fails, and makes the credentials folder first", async () => {
    const calls: string[][] = [];
    let folderThere = false;
    const exec: NonNullable<CliIo["exec"]> = async (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === "create") {
        folderThere = existsSync(dirname(args[args.indexOf("--credentials-file") + 1] ?? ""));
        return { code: 0, output: JSON.stringify({ id: TUNNEL_ID }) };
      }
      if (args[1] === "route" && args[4] === "heel-agents.example.com") {
        return {
          code: 0,
          output: "Added CNAME heel-agents.example.com.other.org which will route to this tunnel",
        };
      }
      return { code: 0, output: "Added CNAME heel.example.com which will route to this tunnel" };
    };
    let stderr = "";
    const io: CliIo = {
      env: { HEEL_HOME: join(tempDir("heel-init-cf-"), "home"), TUNNEL_ORIGIN_CERT: fakeCert() },
      stdin: (async function* () {})(),
      stdout: { write: () => {} },
      stderr: { write: (t) => (stderr += t) },
      exec,
    };
    const cloudflare = ["--approve-from", "cloudflare", "--hostname", "heel.example.com"];
    const agents = ["--agent-hostname", "heel-agents.example.com"];
    expect(await main(["init", "--yes", ...cloudflare, ...agents], io)).toBe(EXIT.failed);
    expect(folderThere).toBe(true);
    expect(stderr).toMatch(/routed heel-agents\.example\.com\.other\.org rather than/);
    expect(calls.at(-1)).toEqual(["cloudflared", "tunnel", "delete", "--force", TUNNEL_ID]);
  });

  it("does nothing on a second run for the same hostnames", async () => {
    const home = join(tempDir("heel-init-cf-"), "home");
    const cloudflared = fakeCloudflared();
    const io: CliIo = {
      env: { HEEL_HOME: home, TUNNEL_ORIGIN_CERT: fakeCert() },
      stdin: (async function* () {})(),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
      exec: cloudflared.exec,
    };
    const args = [
      "init",
      "--yes",
      "--approve-from",
      "cloudflare",
      "--hostname",
      "heel.example.com",
    ];
    expect(await main(args, io)).toBe(EXIT.ok);
    const creates = () => cloudflared.calls.filter((c) => c[2] === "create").length;
    expect(creates()).toBe(1);
    expect(await main(args, io)).toBe(EXIT.ok);
    expect(creates()).toBe(1);
  });
});
