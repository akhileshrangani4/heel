import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { z } from "zod";
import type { Failure } from "../util/result.ts";
import type { ExecFn } from "./common.ts";

/**
 * `heel init --approve-from cloudflare`: a named tunnel on the owner's own
 * domain, routed by hostname to the approval page and, when agents on other
 * machines connect, to the agent plane. cloudflare-init.ts runs these steps.
 */

/**
 * Where the agent plane goes for a Cloudflare approval hostname: a sibling on
 * the same domain, so the free certificate covers it. Null for a bare domain
 * (`example.com`), whose sibling would be another domain (`example-agents.com`).
 */
export function agentHostnameFor(hostname: string): string | null {
  const [first, ...rest] = hostname.split(".");
  if (rest.length < 2) return null;
  return `${first}-agents.${rest.join(".")}`;
}

/** Whether two hostnames sit side by side under the same parent (`a.example.com`, `b.example.com`). */
export function sameParent(a: string, b: string): boolean {
  const parent = (h: string) => h.split(".").slice(1).join(".");
  return a !== b && parent(a) !== "" && parent(a) === parent(b) && parent(a).includes(".");
}

/** A hostname heel can route: lower case labels, at least a name and a domain. */
export function isHostname(text: string): boolean {
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(text);
}

/** The agent hostname heel init settles on, or a question to ask first. */
export type AgentHostnameChoice =
  | { kind: "set"; agentHostname: string | null }
  | { kind: "ask"; ifYes: string };

/**
 * Pure: whether the tunnel routes agents, and on which hostname.
 * `--agent-hostname` adds one and `--no-agent-hostname` removes it. Neither
 * keeps what heel.yaml has, so the same command run again changes nothing. A
 * first setup has none (approvals only), unless the owner, asked in a
 * terminal, says agents on other machines will connect.
 */
export function chooseAgentHostname(input: {
  /** `--agent-hostname`, lower case. */
  flag: string | undefined;
  /** `--no-agent-hostname`. */
  none: boolean;
  /** The agent hostname heel.yaml has now (`agent_public_url`); null for none. */
  current: string | null;
  /** No tunnel for this approval hostname yet. */
  first: boolean;
  /** heel init may ask: a terminal, without `--yes`. */
  canAsk: boolean;
  /** The hostname a yes gives: `agentHostnameFor(hostname)`. */
  sibling: string;
}): AgentHostnameChoice {
  if (input.flag !== undefined) return { kind: "set", agentHostname: input.flag };
  if (input.none) return { kind: "set", agentHostname: null };
  if (input.current !== null || !input.first || !input.canAsk) {
    return { kind: "set", agentHostname: input.current };
  }
  return { kind: "ask", ifYes: input.sibling };
}

/** A tunnel heel set up before, as the cloudflared.yml it wrote says. */
export interface ExistingTunnel {
  tunnelId: string;
  credentialsFile: string;
  /** The first ingress hostname: the approval page. */
  hostname: string;
  /** The second, if any: the agent plane. */
  agentHostname: string | null;
}

const TunnelFile = z.object({
  tunnel: z.string().min(1),
  "credentials-file": z.string().min(1),
  ingress: z.array(z.object({ hostname: z.string().optional() })),
});

/** Pure: the tunnel a cloudflared.yml describes, or null when it isn't one heel wrote. */
export function existingTunnel(text: string): ExistingTunnel | null {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) return null;
  const parsed = TunnelFile.safeParse(doc.toJS());
  if (!parsed.success) return null;
  const [hostname, agentHostname] = parsed.data.ingress.flatMap((rule) => rule.hostname ?? []);
  if (hostname === undefined) return null;
  return {
    tunnelId: parsed.data.tunnel,
    credentialsFile: parsed.data["credentials-file"],
    hostname,
    agentHostname: agentHostname ?? null,
  };
}

/** What heel init does about the tunnel. */
export type TunnelPlan =
  | { kind: "create" }
  | {
      kind: "reuse";
      tunnel: ExistingTunnel;
      /** An agent hostname to route to the tunnel first; null for none. */
      route: string | null;
      /** An agent hostname the tunnel stops routing, whose DNS record is left behind; null for none. */
      dropped: string | null;
    };

/**
 * Pure: the tunnel already made for this approval hostname is kept, so
 * adding or removing the agent hostname never moves the approval page or
 * its passkeys. Any other approval hostname gets a new tunnel.
 */
export function planTunnel(input: {
  existing: ExistingTunnel | null;
  hostname: string;
  agentHostname: string | null;
  /** heel.yaml's agent hostname before this run: its DNS record exists even when the ingress lost it. */
  configured: string | null;
  /** `--agent-hostname` named it: route it again, in case its DNS record was deleted. */
  reroute: boolean;
}): TunnelPlan {
  const { existing, agentHostname } = input;
  if (existing === null || existing.hostname !== input.hostname) return { kind: "create" };
  const previous = existing.agentHostname ?? input.configured;
  return {
    kind: "reuse",
    tunnel: existing,
    route: toRoute(agentHostname, existing.agentHostname, input.reroute),
    dropped: toDrop(previous, agentHostname),
  };
}

function toRoute(wanted: string | null, routed: string | null, reroute: boolean): string | null {
  if (wanted === null) return null;
  if (reroute || wanted !== routed) return wanted;
  return null;
}

function toDrop(previous: string | null, wanted: string | null): string | null {
  if (previous === null || previous === wanted) return null;
  return previous;
}

/** The cloudflared config heel writes: the approval page, the agent plane when it's routed, and nothing else. */
export function cloudflaredConfig(input: {
  tunnelId: string;
  credentialsFile: string;
  hostname: string;
  agentHostname: string | null;
  ports: { agent: number; human: number };
}): string {
  const routes: [string, number][] = [[input.hostname, input.ports.human]];
  if (input.agentHostname !== null) routes.push([input.agentHostname, input.ports.agent]);
  return [
    "# Written by heel init --approve-from cloudflare. heel runs this tunnel itself.",
    `tunnel: ${input.tunnelId}`,
    `credentials-file: ${JSON.stringify(input.credentialsFile)}`,
    "ingress:",
    ...routes.flatMap(([hostname, port]) => [
      `  - hostname: ${hostname}`,
      `    service: http://127.0.0.1:${port}`,
    ]),
    "  - service: http_status:404",
    "",
  ].join("\n");
}

/** Whether cloudflared is installed and signed in, so it can make tunnels and DNS records. */
export async function cloudflaredReady(
  exec: ExecFn,
  /** Whether cloudflared's login certificate is there (`~/.cloudflared/cert.pem`). */
  loggedIn: boolean,
): Promise<{ ok: true } | Failure<"not_installed" | "not_signed_in">> {
  const version = await exec("cloudflared", ["--version"]);
  if (version.code === 127) {
    return {
      ok: false,
      code: "not_installed",
      message:
        "cloudflared isn't installed here. Install it (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), run `cloudflared tunnel login` once to pick your domain, then run this again.",
    };
  }
  if (!loggedIn) {
    return {
      ok: false,
      code: "not_signed_in",
      message:
        "cloudflared isn't signed in to Cloudflare yet. Run `cloudflared tunnel login`, choose the domain heel's address is on, then run this again.",
    };
  }
  return { ok: true };
}

/** Points `hostname`'s DNS at the tunnel, and checks Cloudflare made the record asked for. */
export async function routeDns(
  exec: ExecFn,
  tunnelId: string,
  hostname: string,
): Promise<{ ok: true } | Failure<"wrong_zone" | "route_failed">> {
  const routed = await exec("cloudflared", ["tunnel", "route", "dns", tunnelId, hostname]);
  // cloudflared names the record it added; a name outside the zone comes back with the zone added.
  const added = /Added CNAME (\S+)/.exec(routed.output)?.[1];
  if (added !== undefined && added.toLowerCase().replace(/\.$/, "") !== hostname) {
    return {
      ok: false,
      code: "wrong_zone",
      message: `Cloudflare routed ${added} rather than ${hostname}: ${hostname} isn't on the domain cloudflared is signed in to. Use hostnames on that domain.`,
    };
  }
  if (routed.code !== 0) {
    return {
      ok: false,
      code: "route_failed",
      message: `\`cloudflared tunnel route dns\` for ${hostname} failed: ${routed.output.trim().slice(0, 300)}. If a DNS record with that name already exists for something else, pick another hostname.`,
    };
  }
  return { ok: true };
}

/** Why cloudflared couldn't make the tunnel or route a hostname to it. */
export type TunnelFailure = Failure<
  "not_installed" | "not_signed_in" | "create_failed" | "wrong_zone" | "route_failed"
>;

/**
 * Creates a named tunnel, with its credentials in heel's home, and routes
 * the hostnames to it. Needs `cloudflared tunnel login` done once, in the
 * browser, for the domain.
 */
export async function setUpCloudflare(
  exec: ExecFn,
  input: {
    home: string;
    hostname: string;
    agentHostname: string | null;
    loggedIn: boolean;
    /** A short random suffix for the tunnel's name. */
    suffix: string;
  },
): Promise<{ ok: true; tunnelId: string; credentialsFile: string } | TunnelFailure> {
  const ready = await cloudflaredReady(exec, input.loggedIn);
  if (!ready.ok) return ready;
  const credentialsFile = join(input.home, "cloudflared", `heel-${input.suffix}.json`);
  const created = await exec("cloudflared", [
    "tunnel",
    "create",
    "--output",
    "json",
    "--credentials-file",
    credentialsFile,
    `heel-${input.suffix}`,
  ]);
  let tunnelId: string | undefined;
  try {
    // cloudflared logs to stderr too, so only stdout is the JSON (#370).
    tunnelId = (JSON.parse(created.stdout ?? created.output) as { id?: string }).id;
  } catch {
    tunnelId = undefined;
  }
  if (created.code !== 0 || tunnelId === undefined) {
    return {
      ok: false,
      code: "create_failed",
      message: `\`cloudflared tunnel create\` failed: ${created.output.trim().slice(0, 300)}`,
    };
  }
  for (const hostname of [input.hostname, input.agentHostname]) {
    if (hostname === null) continue;
    const routed = await routeDns(exec, tunnelId, hostname);
    if (!routed.ok) {
      // Leave nothing half made: the tunnel goes, and with it any route it got.
      await exec("cloudflared", ["tunnel", "delete", "--force", tunnelId]);
      return { ...routed, message: `${routed.message} heel removed the tunnel it had just made.` };
    }
  }
  return { ok: true, tunnelId, credentialsFile };
}

/** Points heel.yaml at the cloudflared config, so heel runs the tunnel. Writes only a change. */
export function writeTunnelConfig(configPath: string, file: string): boolean {
  const doc = parseDocument(readFileSync(configPath, "utf8"));
  if (doc.getIn(["tunnel", "cloudflare", "config"]) === file) return false;
  doc.setIn(["tunnel", "cloudflare", "config"], file);
  writeFileSync(configPath, doc.toString());
  return true;
}
