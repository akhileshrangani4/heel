import type { HeelConfig } from "../config/resolve.ts";
import { parseJson } from "../definitions/decode.ts";
import { agentHostnameFor } from "./cloudflare.ts";

/**
 * `heel status` for a heel with a Cloudflare tunnel: what the tunnel
 * exposes, asked the way anyone on the internet would ask, with one HTTPS
 * request per hostname. DNS alone can't say: a wildcard record answers every
 * name, so only the answer tells heel apart from the tunnel's 404 or another
 * site.
 */

type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** What one request to a tunnel hostname found. */
export type Probe =
  /** Cloudflare Access sent it to sign in first. */
  | { kind: "access" }
  /** heel's agent plane answered: its JSON refusal, for a missing token or a host it no longer serves. */
  | { kind: "heel" }
  /** Something else answered: the tunnel's 404, a Cloudflare error, another site. */
  | { kind: "other" }
  /** DNS has no such name. */
  | { kind: "no_name" }
  /** No answer to read: a timeout or another error. Never taken to mean "not exposed". */
  | { kind: "unknown"; why: string };

const TIMEOUT_SECONDS = 3;

export async function probe(fetchFn: FetchFn, url: string): Promise<Probe> {
  try {
    const response = await fetchFn(url, {
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(TIMEOUT_SECONDS * 1000),
    });
    if (toAccess(response, url)) return { kind: "access" };
    if (heelRefusal(await response.text())) return { kind: "heel" };
    return { kind: "other" };
  } catch (error) {
    return unanswered(error);
  }
}

/** A redirect to Cloudflare Access's sign-in (`<team>.cloudflareaccess.com`). */
function toAccess(response: Response, url: string): boolean {
  const location = response.headers.get("location");
  if (response.status < 300 || response.status > 399 || location === null) return false;
  if (!URL.canParse(location, url)) return false;
  return new URL(location, url).hostname.endsWith(".cloudflareaccess.com");
}

/** heel's agent-plane refusal: `{ status: "denied", reason }` (require-agent.ts, allowed-hosts.ts). */
function heelRefusal(body: string): boolean {
  const json = parseJson(body);
  if (!json.ok || typeof json.parsed !== "object" || json.parsed === null) return false;
  const { status, reason } = json.parsed as { status?: unknown; reason?: unknown };
  return status === "denied" && typeof reason === "string";
}

/** fetch's error, as Node shapes it: a TimeoutError, or a TypeError whose cause has the system's code. */
type FetchError = { name?: string; message?: string; cause?: { code?: string; message?: string } };

function unanswered(error: unknown): Probe {
  const { name, message, cause } = (error ?? {}) as FetchError;
  if (name === "TimeoutError") {
    return { kind: "unknown", why: `no answer in ${TIMEOUT_SECONDS} seconds` };
  }
  if (cause?.code === "ENOTFOUND") return { kind: "no_name" };
  return { kind: "unknown", why: cause?.code ?? cause?.message ?? message ?? String(error) };
}

/** What `heel status` shows about the tunnel: its rows, and anything under Needs you. */
export interface TunnelStatus {
  rows: [string, string][];
  problems: string[];
}

/** The agent hostname checked: heel.yaml's, or where `heel init` would put one. */
interface AgentCheck {
  host: string;
  /** `https://` and the host, with any port. */
  origin: string;
  /** heel.yaml has it as `agent_public_url`: agents on other machines use it. */
  configured: boolean;
  probe: Probe;
}

/** Pure: the Tunnel and Agent URL rows, and the problems worth acting on. */
export function tunnelStatus(input: {
  hostname: string;
  approvals: Probe;
  agents: AgentCheck | null;
  agentPort: number;
}): TunnelStatus {
  const rows: [string, string][] = [["Tunnel", approvalWords(input.approvals)]];
  const { agents } = input;
  if (agents === null) {
    rows.push(["Agent URL", "this computer only"]);
    return { rows, problems: [] };
  }
  if (agents.configured) return configuredStatus(rows, agents, input.hostname);
  if (agents.probe.kind === "heel") {
    rows.push(["Agent URL", `this computer only, but ${agents.host} still reaches heel`]);
    const problem = `${agents.host} still reaches heel's agent plane, though agents connect on this computer only. Restart heel so its tunnel drops that name: heel restart. If it still does after that, something else routes ${agents.host} to port ${input.agentPort}.`;
    return { rows, problems: [problem] };
  }
  rows.push(["Agent URL", `this computer only (${agents.host} ${unexposedWords(agents.probe)})`]);
  return { rows, problems: [] };
}

function configuredStatus(
  rows: [string, string][],
  agents: AgentCheck,
  hostname: string,
): TunnelStatus {
  const url = `${agents.origin}/mcp`;
  const { probe } = agents;
  if (probe.kind === "heel") return { rows: [...rows, ["Agent URL", url]], problems: [] };
  if (probe.kind === "access") {
    return { rows: [...rows, ["Agent URL", `${url}, behind Cloudflare Access`]], problems: [] };
  }
  if (probe.kind === "unknown") {
    return { rows: [...rows, ["Agent URL", `${url}, not checked (${probe.why})`]], problems: [] };
  }
  const problem = `agent_public_url is ${agents.origin}, but that address doesn't reach heel, so agents on other machines can't connect. If you just added it, restart heel: heel restart. Otherwise route it again with heel init --approve-from cloudflare --hostname ${hostname} --agent-hostname ${agents.host}, or drop it with --no-agent-hostname.`;
  return { rows: [...rows, ["Agent URL", `${url} doesn't reach heel`]], problems: [problem] };
}

const APPROVAL_WORDS: Record<Exclude<Probe["kind"], "unknown">, string> = {
  access: "approval page behind Cloudflare Access",
  heel: "approval page without Cloudflare Access",
  other: "approval page without Cloudflare Access",
  no_name: "approval page has no DNS record",
};

function approvalWords(probe: Probe): string {
  if (probe.kind === "unknown") return `approval page not checked (${probe.why})`;
  return APPROVAL_WORDS[probe.kind];
}

/** Why an agent hostname heel doesn't use is fine, or that heel couldn't tell. */
function unexposedWords(probe: Probe): string {
  if (probe.kind === "unknown") return `not checked: ${probe.why}`;
  if (probe.kind === "access") return "is behind Cloudflare Access";
  return "doesn't reach heel";
}

/** The parts of heel.yaml the check reads. */
type TunnelConfig = Pick<HeelConfig, "publicUrl" | "agentPublicUrl" | "listen">;

/** Asks both hostnames at once: the approval page, and the agent hostname in use or the one heel init would add. */
export async function checkTunnel(config: TunnelConfig, fetchFn: FetchFn): Promise<TunnelStatus> {
  const [approvals, agents] = await Promise.all([
    probe(fetchFn, `${config.publicUrl.origin}/`),
    checkAgents(fetchFn, agentTarget(config)),
  ]);
  return tunnelStatus({
    hostname: config.publicUrl.hostname,
    approvals,
    agents,
    agentPort: config.listen.agent.port,
  });
}

type AgentTarget = Omit<AgentCheck, "probe">;

/** `agent_public_url`, or where heel init would put the agent plane; null for a bare domain. */
function agentTarget(config: TunnelConfig): AgentTarget | null {
  const url = config.agentPublicUrl;
  if (url !== null) return { host: url.hostname, origin: url.origin, configured: true };
  const sibling = agentHostnameFor(config.publicUrl.hostname);
  if (sibling === null) return null;
  return { host: sibling, origin: `https://${sibling}`, configured: false };
}

async function checkAgents(
  fetchFn: FetchFn,
  target: AgentTarget | null,
): Promise<AgentCheck | null> {
  if (target === null) return null;
  return { ...target, probe: await probe(fetchFn, `${target.origin}/mcp`) };
}
