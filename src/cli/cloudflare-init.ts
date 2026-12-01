import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import type { Failure } from "../util/result.ts";
import { listenPorts, type PublicAddresses, writeAddresses } from "./approve-from.ts";
import {
  agentHostnameFor,
  isHostname,
  sameParent,
  setUpCloudflare,
  writeTunnelConfig,
} from "./cloudflare.ts";
import { type CliIo, UsageError } from "./common.ts";
import { type InitStep, touched } from "./init.ts";

/**
 * `heel init --approve-from cloudflare`: checks the hostnames, makes the
 * tunnel with cloudflare.ts, and writes cloudflared.yml and heel.yaml.
 */

function cloudflareFailure(set: { ok: true } | Failure<string>): string {
  if (set.ok) return "cloudflared gave no tunnel";
  return set.message;
}

export async function initCloudflare(
  io: CliIo,
  input: {
    home: string;
    configPath: string;
    /** What heel init did so far; files this writes are added. */
    steps: InitStep[];
    hostname: string | undefined;
    agentHostname: string | undefined;
    /** Why heel can't take these addresses, before cloudflared makes anything; null when it can. */
    precheck: (want: PublicAddresses) => string | null;
  },
): Promise<{ ok: true; addresses: PublicAddresses } | Failure<"blocked" | "cloudflare_failed">> {
  const { home, configPath, steps } = input;
  const hostname = input.hostname?.toLowerCase();
  if (hostname === undefined || !isHostname(hostname)) {
    throw new UsageError(
      "--approve-from cloudflare needs --hostname, the address on your Cloudflare domain to approve at, like heel.example.com",
    );
  }
  const agentHostname = (input.agentHostname ?? agentHostnameFor(hostname) ?? "").toLowerCase();
  if (agentHostname === "") {
    throw new UsageError(
      `--hostname ${hostname} is a bare domain: use a name under it, like heel.${hostname}, so the agent plane can sit beside it`,
    );
  }
  if (!isHostname(agentHostname) || !sameParent(hostname, agentHostname)) {
    throw new UsageError(
      "--agent-hostname must sit beside --hostname under the same parent domain, like heel.example.com and heel-agents.example.com",
    );
  }
  const ports = listenPorts(readFileSync(configPath, "utf8"));
  if (io.exec === undefined) {
    throw new UsageError(
      "heel init --approve-from cloudflare runs cloudflared, which this heel can't",
    );
  }
  // Checked before cloudflared creates anything: heel.yaml's addresses, and a passkey it would orphan.
  const want = { approvals: `https://${hostname}`, agents: `https://${agentHostname}` };
  const blocked = input.precheck(want);
  if (blocked !== null) return { ok: false, code: "blocked", message: blocked };
  // Already set up for these hostnames: nothing to make again.
  const existing = parseDocument(readFileSync(configPath, "utf8"));
  if (
    existing.getIn(["tunnel", "cloudflare", "config"]) !== undefined &&
    String(existing.get("public_url") ?? "").replace(/\/$/, "") === want.approvals &&
    String(existing.get("agent_public_url") ?? "").replace(/\/$/, "") === want.agents
  ) {
    return { ok: true, addresses: want };
  }
  // cloudflared won't make the folder its credentials go in.
  mkdirSync(join(home, "cloudflared"), { recursive: true, mode: 0o700 });
  const set = await setUpCloudflare(io.exec, {
    home,
    hostname,
    agentHostname,
    ports,
    loggedIn: [
      io.env["TUNNEL_ORIGIN_CERT"],
      join(homedir(), ".cloudflared", "cert.pem"),
      join(homedir(), ".cloudflare-warp", "cert.pem"),
      "/etc/cloudflared/cert.pem",
    ].some((path) => path !== undefined && existsSync(path)),
    suffix: randomBytes(3).toString("hex"),
  });
  if (!set.ok || set.addresses === null || set.config === undefined) {
    return { ok: false, code: "cloudflare_failed", message: cloudflareFailure(set) };
  }
  const written = writeAddresses(configPath, set.addresses);
  if (!written.ok) return { ok: false, code: "cloudflare_failed", message: written.message };
  const tunnelFile = join(home, "cloudflared.yml");
  if (existsSync(tunnelFile)) steps.push({ what: tunnelFile, done: "kept" });
  writeFileSync(tunnelFile, set.config, { mode: 0o600 });
  writeTunnelConfig(configPath, "cloudflared.yml");
  touched(steps, tunnelFile);
  touched(steps, configPath);
  return { ok: true, addresses: set.addresses };
}
