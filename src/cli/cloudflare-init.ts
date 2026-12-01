import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseDocument } from "yaml";
import type { Failure } from "../util/result.ts";
import {
  configuredAddresses,
  listenPorts,
  type PublicAddresses,
  writeAddresses,
} from "./approve-from.ts";
import {
  type AgentHostnameChoice,
  agentHostnameFor,
  chooseAgentHostname,
  cloudflaredConfig,
  cloudflaredReady,
  type ExistingTunnel,
  existingTunnel,
  isHostname,
  planTunnel,
  routeDns,
  sameParent,
  setUpCloudflare,
  type TunnelFailure,
  type TunnelPlan,
  writeTunnelConfig,
} from "./cloudflare.ts";
import { type CliIo, type ExecFn, UsageError } from "./common.ts";
import { type InitStep, touched } from "./init.ts";

/**
 * `heel init --approve-from cloudflare`: settles the hostnames, makes a
 * tunnel or changes the one heel has (cloudflare.ts), and writes
 * cloudflared.yml and heel.yaml only where they change.
 */

export async function initCloudflare(
  io: CliIo,
  input: {
    home: string;
    configPath: string;
    /** What heel init did so far; files this writes are added. */
    steps: InitStep[];
    flags: {
      hostname: string | undefined;
      agentHostname: string | undefined;
      noAgentHostname: boolean;
    };
    /** Asks a yes or no question; only in a terminal without `--yes`. */
    askYes?: (question: string) => Promise<boolean>;
    /** Why heel can't take these addresses, before cloudflared makes anything; null when it can. */
    precheck: (want: PublicAddresses) => string | null;
  },
): Promise<
  | { ok: true; addresses: PublicAddresses; restart: boolean; note: string | null }
  | TunnelFailure
  | Failure<"blocked" | "address_set" | "not_a_mapping">
> {
  const { home, configPath, steps, flags } = input;
  const hostname = flags.hostname?.toLowerCase();
  if (hostname === undefined || !isHostname(hostname)) {
    throw new UsageError(
      "--approve-from cloudflare needs --hostname, the address on your Cloudflare domain to approve at, like heel.example.com",
    );
  }
  const sibling = agentHostnameFor(hostname);
  if (sibling === null) {
    throw new UsageError(
      `--hostname ${hostname} is a bare domain: use a name under it, like heel.${hostname}, so the agent plane can sit beside it`,
    );
  }
  if (io.exec === undefined) {
    throw new UsageError(
      "heel init --approve-from cloudflare runs cloudflared, which this heel can't",
    );
  }
  const configText = readFileSync(configPath, "utf8");
  const tunnelPath = tunnelFileIn(home, configText);
  const existing = readTunnel(tunnelPath);
  const configured = hostOf(configuredAddresses(configText).agents);
  const choice = chooseAgentHostname({
    flag: flags.agentHostname?.toLowerCase(),
    none: flags.noAgentHostname,
    current: configured,
    first: existing === null || existing.hostname !== hostname,
    canAsk: input.askYes !== undefined,
    sibling,
  });
  const agentHostname = await settle(choice, input.askYes);
  // Checked before cloudflared changes anything: heel.yaml's addresses, and a passkey it would orphan.
  const want = { approvals: `https://${hostname}`, agents: httpsOf(agentHostname) };
  const blocked = input.precheck(want);
  if (blocked !== null) return { ok: false, code: "blocked", message: blocked };
  if (
    agentHostname !== null &&
    (!isHostname(agentHostname) || !sameParent(hostname, agentHostname))
  ) {
    throw new UsageError(
      `the agent hostname ${agentHostname} must sit beside ${hostname} under the same parent domain, like heel.example.com and heel-agents.example.com`,
    );
  }
  const plan = planTunnel({
    existing,
    hostname,
    agentHostname,
    configured,
    reroute: flags.agentHostname !== undefined,
  });
  const tunnel = await tunnelFor(io.exec, plan, {
    home,
    hostname,
    agentHostname,
    loggedIn: loggedIn(io.env["TUNNEL_ORIGIN_CERT"]),
  });
  if (!tunnel.ok) return tunnel;
  // heel.yaml's addresses first: the one write here that can refuse.
  const written = writeAddresses(configPath, want);
  if (!written.ok) return written;
  const tunnelFile = tunnelFileFor(plan, tunnelPath, home);
  if (existsSync(tunnelFile)) steps.push({ what: tunnelFile, done: "kept" });
  const config = cloudflaredConfig({
    tunnelId: tunnel.tunnelId,
    credentialsFile: tunnel.credentialsFile,
    hostname,
    agentHostname,
    ports: listenPorts(configText),
  });
  const wroteTunnel = writeChanged(tunnelFile, config);
  const pointed = plan.kind === "create" && writeTunnelConfig(configPath, "cloudflared.yml");
  if (wroteTunnel) touched(steps, tunnelFile);
  if (written.changed || pointed) touched(steps, configPath);
  return {
    ok: true,
    addresses: want,
    // heel reads its addresses and the tunnel config only when it starts.
    restart: tunnelPath !== null && (wroteTunnel || written.changed || pointed),
    note: droppedNote(plan),
  };
}

/** The tunnel's id and credentials: a new tunnel, or the one heel has, with the agent hostname routed first if it needs to be. */
async function tunnelFor(
  exec: ExecFn,
  plan: TunnelPlan,
  input: { home: string; hostname: string; agentHostname: string | null; loggedIn: boolean },
): Promise<{ ok: true; tunnelId: string; credentialsFile: string } | TunnelFailure> {
  if (plan.kind === "create") {
    // cloudflared won't make the folder its credentials go in.
    mkdirSync(join(input.home, "cloudflared"), { recursive: true, mode: 0o700 });
    return setUpCloudflare(exec, { ...input, suffix: randomBytes(3).toString("hex") });
  }
  if (plan.route !== null) {
    const ready = await cloudflaredReady(exec, input.loggedIn);
    if (!ready.ok) return ready;
    const routed = await routeDns(exec, plan.tunnel.tunnelId, plan.route);
    if (!routed.ok) return { ...routed, message: `${routed.message} heel changed nothing.` };
  }
  return { ok: true, tunnelId: plan.tunnel.tunnelId, credentialsFile: plan.tunnel.credentialsFile };
}

/** The agent hostname, once the owner answers when heel had to ask. */
async function settle(
  choice: AgentHostnameChoice,
  askYes: ((question: string) => Promise<boolean>) | undefined,
): Promise<string | null> {
  if (choice.kind === "set") return choice.agentHostname;
  if (await askYes?.("Will agents on other machines connect to this heel?")) return choice.ifYes;
  return null;
}

/** cloudflared can't delete a DNS record, so heel names the one to delete. */
function droppedNote(plan: TunnelPlan): string | null {
  if (plan.kind !== "reuse" || plan.dropped === null) return null;
  const name = plan.dropped;
  return `${name} is no longer routed to heel. cloudflared can't delete DNS records, so delete the CNAME record ${name} in Cloudflare (your domain, DNS, Records). Until then that name reaches the tunnel, which answers 404.`;
}

/** The cloudflared.yml heel.yaml points at (`tunnel.cloudflare.config`, from heel's home), or null for none. */
function tunnelFileIn(home: string, configText: string): string | null {
  const file = parseDocument(configText).getIn(["tunnel", "cloudflare", "config"]);
  if (typeof file !== "string") return null;
  return resolve(home, file);
}

function readTunnel(path: string | null): ExistingTunnel | null {
  if (path === null || !existsSync(path)) return null;
  return existingTunnel(readFileSync(path, "utf8"));
}

/** Where cloudflared.yml goes: where it is for the tunnel heel keeps, in heel's home for a new one. */
function tunnelFileFor(plan: TunnelPlan, current: string | null, home: string): string {
  if (plan.kind === "reuse" && current !== null) return current;
  return join(home, "cloudflared.yml");
}

/** The host of an address heel.yaml has; one that isn't a URL comes back as it is, and fails the hostname check. */
function hostOf(address: string | null): string | null {
  if (address === null) return null;
  if (URL.canParse(address)) return new URL(address).hostname;
  return address;
}

function httpsOf(hostname: string | null): string | null {
  if (hostname === null) return null;
  return `https://${hostname}`;
}

function loggedIn(originCert: string | undefined): boolean {
  return [
    originCert,
    join(homedir(), ".cloudflared", "cert.pem"),
    join(homedir(), ".cloudflare-warp", "cert.pem"),
    "/etc/cloudflared/cert.pem",
  ].some((path) => path !== undefined && existsSync(path));
}

/** Writes `text` unless the file already holds it; whether it wrote. */
function writeChanged(path: string, text: string): boolean {
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  writeFileSync(path, text, { mode: 0o600 });
  return true;
}
