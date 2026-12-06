import type { Failure } from "../../util/result.ts";
import type { ApiFailure, CloudflareApi } from "./api.ts";

/** What `heel harden` protects: heel's tunnel, from the cloudflared.yml heel wrote. */
export interface HardenTarget {
  hostname: string;
  agentHostname: string | null;
  tunnelId: string;
  /** The one address Access lets in. */
  email: string;
}

export interface Zone {
  id: string;
  name: string;
  accountId: string;
}

interface AccessApp {
  id: string;
  name?: string;
  domain?: string;
  destinations?: { uri?: string }[];
}

export interface RateLimitRule {
  id?: string;
  description?: string;
  expression?: string;
  [key: string]: unknown;
}

/** What Cloudflare has now, read before anything changes. */
export interface HardenState {
  zone: Zone;
  /** The Zero Trust team's sign-in domain, like `you.cloudflareaccess.com`. */
  team: string;
  /** How many login methods Access has; with none, heel adds one-time PIN by email. */
  loginMethods: number;
  /** The Access app covering the approval hostname, if one does. */
  app: AccessApp | null;
  /** The Bypass app for the paths agents call without Access, if one covers them. */
  bypass: AccessApp | null;
  /** The zone's rate-limit rules; null when it has none yet. */
  rateLimit: { rules: RateLimitRule[] } | null;
  /** CNAMEs to heel's tunnel for names heel no longer serves. */
  staleDns: { id: string; name: string }[];
}

/** The paths agents on other machines call on the approval hostname, which Access must let through. */
export function bypassUris(hostname: string): string[] {
  return [`${hostname}/.well-known/*`, `${hostname}/oauth/register`, `${hostname}/oauth/token`];
}

/** The description heel's rate-limit rule carries, so a rerun finds it. */
export const RATE_LIMIT_TAG = "heel: approval page";

export type ProbeFailure = ApiFailure | Failure<"no_zone" | "no_zero_trust">;

/** Pure: the zones a hostname could sit in, longest first: a.b.example.com, b.example.com, example.com. */
export function zoneCandidates(hostname: string): string[] {
  const labels = hostname.split(".");
  const names: string[] = [];
  for (let i = 1; i <= labels.length - 2; i++) names.push(labels.slice(i).join("."));
  return names;
}

async function findZone(
  api: CloudflareApi,
  hostname: string,
): Promise<{ ok: true; zone: Zone } | ProbeFailure> {
  for (const name of zoneCandidates(hostname)) {
    const found = await api.get<{ id: string; name: string; account: { id: string } }[]>(
      `/zones?name=${encodeURIComponent(name)}`,
    );
    if (!found.ok) return found;
    const zone = found.result[0];
    if (zone !== undefined) {
      return { ok: true, zone: { id: zone.id, name: zone.name, accountId: zone.account.id } };
    }
  }
  return {
    ok: false,
    code: "no_zone",
    message: `The token can't see a Cloudflare zone for ${hostname}. Give it Zone Read on that domain.`,
  };
}

function covers(app: AccessApp, uri: string): boolean {
  if (app.domain === uri) return true;
  return (app.destinations ?? []).some((d) => d.uri === uri);
}

/** Reads everything `heel harden` might change. Changes nothing. */
export async function probeHarden(
  api: CloudflareApi,
  target: HardenTarget,
): Promise<{ ok: true; state: HardenState } | ProbeFailure> {
  const zoned = await findZone(api, target.hostname);
  if (!zoned.ok) return zoned;
  const { zone } = zoned;
  const account = `/accounts/${zone.accountId}/access`;
  const org = await api.get<{ auth_domain?: string }>(`${account}/organizations`);
  if (!org.ok && org.code !== "cloudflare_not_found") return org;
  if (!org.ok || typeof org.result.auth_domain !== "string") {
    return {
      ok: false,
      code: "no_zero_trust",
      message:
        "This Cloudflare account has no Zero Trust team yet, which Access needs. Open Zero Trust in the Cloudflare dashboard once, pick a team name and the Free plan, then run heel harden again.",
    };
  }
  const idps = await api.get<unknown[]>(`${account}/identity_providers`);
  if (!idps.ok) return idps;
  const apps = await api.get<AccessApp[]>(`${account}/apps`);
  if (!apps.ok) return apps;
  const [bypassProbe] = bypassUris(target.hostname).slice(-1);
  const ruleset = await api.get<{ rules?: RateLimitRule[] }>(
    `/zones/${zone.id}/rulesets/phases/http_ratelimit/entrypoint`,
  );
  if (!ruleset.ok && ruleset.code !== "cloudflare_not_found") return ruleset;
  let rateLimit: HardenState["rateLimit"] = null;
  if (ruleset.ok) rateLimit = { rules: ruleset.result.rules ?? [] };
  const records = await api.get<{ id: string; name: string }[]>(
    `/zones/${zone.id}/dns_records?type=CNAME&per_page=500&content=${target.tunnelId}.cfargotunnel.com`,
  );
  if (!records.ok) return records;
  const serving = [target.hostname, target.agentHostname];
  return {
    ok: true,
    state: {
      zone,
      team: org.result.auth_domain,
      loginMethods: idps.result.length,
      app: apps.result.find((app) => covers(app, target.hostname)) ?? null,
      bypass: apps.result.find((app) => covers(app, bypassProbe ?? "")) ?? null,
      rateLimit,
      staleDns: records.result
        .filter((r) => !serving.includes(r.name))
        .map((r) => ({ id: r.id, name: r.name })),
    },
  };
}
