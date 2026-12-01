import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import type { SetupOutcome } from "./approve-from.ts";
import type { ExecFn } from "./common.ts";

/**
 * `heel init --approve-from cloudflare`: a named tunnel on the owner's own
 * domain, routed to both planes by hostname.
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

/** The cloudflared config heel writes: both planes by hostname, and nothing else. */
export function cloudflaredConfig(input: {
  tunnelId: string;
  credentialsFile: string;
  hostname: string;
  agentHostname: string;
  ports: { agent: number; human: number };
}): string {
  return [
    "# Written by heel init --approve-from cloudflare. heel runs this tunnel itself.",
    `tunnel: ${input.tunnelId}`,
    `credentials-file: ${JSON.stringify(input.credentialsFile)}`,
    "ingress:",
    `  - hostname: ${input.hostname}`,
    `    service: http://127.0.0.1:${input.ports.human}`,
    `  - hostname: ${input.agentHostname}`,
    `    service: http://127.0.0.1:${input.ports.agent}`,
    "  - service: http_status:404",
    "",
  ].join("\n");
}

/**
 * Creates a named tunnel for both planes, with its credentials in heel's
 * home, and routes the two hostnames to it. Needs `cloudflared tunnel login`
 * done once, in the browser, for the domain.
 */
export async function setUpCloudflare(
  exec: ExecFn,
  input: {
    home: string;
    hostname: string;
    agentHostname: string;
    ports: { agent: number; human: number };
    /** Whether cloudflared's login certificate is there (`~/.cloudflared/cert.pem`). */
    loggedIn: boolean;
    /** A short random suffix for the tunnel's name. */
    suffix: string;
  },
): Promise<
  SetupOutcome<
    "not_installed" | "not_signed_in" | "create_failed" | "wrong_zone" | "route_failed"
  > & { config?: string; credentialsFile?: string }
> {
  const version = await exec("cloudflared", ["--version"]);
  if (version.code === 127) {
    return {
      ok: false,
      code: "not_installed",
      message:
        "cloudflared isn't installed here. Install it (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), run `cloudflared tunnel login` once to pick your domain, then run this again.",
    };
  }
  if (!input.loggedIn) {
    return {
      ok: false,
      code: "not_signed_in",
      message:
        "cloudflared isn't signed in to Cloudflare yet. Run `cloudflared tunnel login`, choose the domain heel's address is on, then run this again.",
    };
  }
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
    const routed = await exec("cloudflared", ["tunnel", "route", "dns", tunnelId, hostname]);
    // cloudflared names the record it added; a name outside the zone comes back with the zone added.
    const added = /Added CNAME (\S+)/.exec(routed.output)?.[1];
    const wrong = added !== undefined && added.toLowerCase().replace(/\.$/, "") !== hostname;
    if (routed.code !== 0 || wrong) {
      // Leave nothing half made: the tunnel goes, and with it any route it got.
      await exec("cloudflared", ["tunnel", "delete", "--force", tunnelId]);
      if (wrong) {
        return {
          ok: false,
          code: "wrong_zone",
          message: `Cloudflare routed ${added} rather than ${hostname}: ${hostname} isn't on the domain cloudflared is signed in to. Use hostnames on that domain.`,
        };
      }
      return {
        ok: false,
        code: "route_failed",
        message: `\`cloudflared tunnel route dns\` for ${hostname} failed: ${routed.output.trim().slice(0, 300)}. heel removed the tunnel it had just made. If a DNS record with that name already exists for something else, pick another hostname.`,
      };
    }
  }
  return {
    ok: true,
    addresses: { approvals: `https://${input.hostname}`, agents: `https://${input.agentHostname}` },
    config: cloudflaredConfig({
      tunnelId,
      credentialsFile,
      hostname: input.hostname,
      agentHostname: input.agentHostname,
      ports: input.ports,
    }),
    credentialsFile,
  };
}

/** Points heel.yaml at the cloudflared config, so heel runs the tunnel. */
export function writeTunnelConfig(configPath: string, file: string): void {
  const doc = parseDocument(readFileSync(configPath, "utf8"));
  doc.setIn(["tunnel", "cloudflare", "config"], file);
  writeFileSync(configPath, doc.toString());
}
