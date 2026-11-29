import type { Failure } from "../util/result.ts";
import type { PublicAddresses, SetupOutcome } from "./approve-from.ts";
import type { ExecFn } from "./common.ts";
import {
  chooseTailnetPorts,
  type PortsRefusal,
  PREFERRED,
  refusalProblem,
  type ServedBy,
  type TailnetPorts,
} from "./tailnet-ports.ts";

/**
 * `heel init --approve-from tailscale`: both planes on the tailnet with
 * `tailscale serve`, on ports nothing else there uses.
 */

/** The JSON a tailscale command printed. Its output is stdout then stderr, so a warning may follow. */
function tailscaleJson(output: string): { ok: true; value: unknown } | Failure<"not_json"> {
  const text = output.trim();
  for (const json of [text, text.slice(0, text.lastIndexOf("}") + 1), text.split("\n")[0]]) {
    if (json === undefined || json === "") continue;
    try {
      return { ok: true, value: JSON.parse(json) as unknown };
    } catch {
      // Try the next reading.
    }
  }
  return { ok: false, code: "not_json", message: "tailscale didn't print JSON" };
}

/** The parts of `tailscale serve status --json` heel reads (Tailscale's ipn.ServeConfig). */
interface ServeConfig {
  TCP?: Record<
    string,
    { HTTPS?: boolean; HTTP?: boolean; TCPForward?: string; TerminateTLS?: string } | null
  >;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string } | null> } | null>;
  Foreground?: Record<string, ServeConfig | null>;
}

/**
 * Who serves each tailnet port of this machine, from `tailscale serve status
 * --json`. A port not in the map is free. A port is heel's only when all it
 * serves is one of heel's planes at `/`; a TCP forward, a foreground `tailscale
 * serve`, another path or another name on it make it someone else's. Null when
 * the output can't be read, so nothing is known to be free.
 */
export function servedPorts(
  output: string,
  name: string,
  ports: { agent: number; human: number },
): Map<number, ServedBy> | null {
  const parsed = tailscaleJson(output);
  if (!parsed.ok) return null;
  // Nothing served at all prints `null`.
  if (parsed.value === null) return new Map();
  if (typeof parsed.value !== "object" || Array.isArray(parsed.value)) return null;
  const config = parsed.value as ServeConfig;
  const served = new Map<number, ServedBy>();
  const mark = (port: number | null, by: ServedBy) => {
    if (port === null || !Number.isInteger(port) || port < 1 || port > 65_535) return;
    const before = served.get(port);
    if (before === undefined || before === by) served.set(port, by);
    else served.set(port, "other");
  };
  // heel's only on this machine's name and that port, proxying `/` to one of heel's planes.
  const planeOf = (hostPort: string, port: number | null, web: WebConfig): ServedBy => {
    if (hostPort !== `${name}:${port}`) return "other";
    const target = proxyTarget(web);
    if (target === `http://127.0.0.1:${ports.human}`) return "approvals";
    if (target === `http://127.0.0.1:${ports.agent}`) return "agents";
    return "other";
  };
  for (const session of Object.values(config.Foreground ?? {})) {
    for (const port of Object.keys(session?.TCP ?? {})) mark(Number(port), "other");
    for (const hostPort of Object.keys(session?.Web ?? {})) mark(portOf(hostPort), "other");
  }
  for (const [port, handler] of Object.entries(config.TCP ?? {})) {
    const httpsOnly =
      handler?.HTTPS === true &&
      handler.HTTP !== true &&
      !handler.TCPForward &&
      !handler.TerminateTLS;
    if (!httpsOnly) mark(Number(port), "other");
  }
  for (const [hostPort, web] of Object.entries(config.Web ?? {})) {
    const port = portOf(hostPort);
    mark(port, planeOf(hostPort, port, web));
  }
  // An HTTPS port with nothing behind it is still Tailscale's to answer.
  for (const port of Object.keys(config.TCP ?? {})) {
    if (!served.has(Number(port))) mark(Number(port), "other");
  }
  return served;
}

type WebConfig = NonNullable<ServeConfig["Web"]>[string];

function portOf(hostPort: string): number | null {
  const digits = /:(\d+)$/.exec(hostPort)?.[1];
  if (digits === undefined) return null;
  return Number(digits);
}

/** Where a served name's one handler, at `/`, proxies to, without a trailing slash. */
function proxyTarget(web: WebConfig): string | undefined {
  const handlers = Object.entries(web?.Handlers ?? {});
  if (handlers.length === 1 && handlers[0]?.[0] === "/") {
    return handlers[0][1]?.Proxy?.replace(/\/$/, "");
  }
  return undefined;
}

/** An HTTPS address on this machine's tailnet name; 443 needs no port. */
function tailnetAddress(name: string, port: number): string {
  if (port === 443) return `https://${name}`;
  return `https://${name}:${port}`;
}

/** The tailnet port an address uses when it's on this machine's name, or null. */
function tailnetPort(address: string | null, name: string): number | null {
  if (address === null || !URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== "https:" || url.hostname !== name.toLowerCase()) return null;
  if (url.port === "") return 443;
  return Number(url.port);
}

/** The commands and heel.yaml lines that set up Tailscale for heel by hand, ready to copy. */
export function tailscaleByHand(
  name: string,
  ports: { agent: number; human: number },
  tailnet: TailnetPorts,
  configPath: string,
): string {
  return [
    "To set it up yourself, run:",
    `  tailscale serve --bg --https=${tailnet.approvals} http://127.0.0.1:${ports.human}`,
    `  tailscale serve --bg --https=${tailnet.agents} http://127.0.0.1:${ports.agent}`,
    `then set these in ${configPath}, and restart heel if it's running:`,
    `  public_url: ${tailnetAddress(name, tailnet.approvals)}`,
    `  agent_public_url: ${tailnetAddress(name, tailnet.agents)}`,
  ].join("\n");
}

interface TailscaleStatus {
  BackendState?: string;
  Self?: { DNSName?: string };
  CertDomains?: string[] | null;
}

function statusFrom(output: string): TailscaleStatus | null {
  const read = tailscaleJson(output);
  if (read.ok && typeof read.value === "object") return read.value as TailscaleStatus | null;
  return null;
}

/**
 * Serves both planes on the tailnet with `tailscale serve`: the approval page
 * on https://<machine>.<tailnet>.ts.net and the agent plane on port 8443. When
 * Tailscale already serves something else on one of those ports, heel takes a
 * free one from 7443 instead and says so in `note`; it never replaces what's
 * there. A rerun keeps the ports heel.yaml and Tailscale already have.
 */
type TailscaleFailure =
  | "not_installed"
  | "unexpected_status"
  | "not_connected"
  | "no_name"
  | "no_certificates"
  | "serve_unreadable"
  | PortsRefusal["code"]
  | "blocked"
  | "serve_failed";

export async function setUpTailscale(
  exec: ExecFn,
  ports: { agent: number; human: number },
  options: {
    /** Runs once the addresses are known and before anything changes; a problem stops it there. */
    precheck?: (addresses: PublicAddresses) => string | null;
    /** `public_url` and `agent_public_url` heel.yaml already has. */
    configured?: { approvals: string | null; agents: string | null };
    /** heel.yaml, named in the lines to set by hand. */
    configPath?: string;
  } = {},
): Promise<SetupOutcome<TailscaleFailure> & { note?: string }> {
  const configPath = options.configPath ?? "heel.yaml";
  const status = await exec("tailscale", ["status", "--json"]);
  if (status.code === 127) {
    return {
      ok: false,
      code: "not_installed",
      message:
        "Tailscale isn't installed here. Install it from https://tailscale.com/download, sign in with `tailscale up`, then run this again.",
    };
  }
  const parsed = statusFrom(status.output);
  if (parsed === null) {
    return {
      ok: false,
      code: "unexpected_status",
      message: `\`tailscale status\` didn't answer as expected: ${status.output.trim().slice(0, 300)}`,
    };
  }
  if (parsed.BackendState !== "Running") {
    return {
      ok: false,
      code: "not_connected",
      message: `Tailscale isn't connected (${parsed.BackendState ?? "unknown"}). Run \`tailscale up\`, then run this again.`,
    };
  }
  const name = parsed.Self?.DNSName?.replace(/\.$/, "");
  if (name === undefined || name === "") {
    return {
      ok: false,
      code: "no_name",
      message:
        "Tailscale didn't give this machine a name. Turn on MagicDNS in the Tailscale admin console (DNS page), then run this again.",
    };
  }
  if ((parsed.CertDomains ?? []).length === 0) {
    return {
      ok: false,
      code: "no_certificates",
      message:
        "Your tailnet doesn't have HTTPS certificates turned on, and a passkey needs HTTPS. Turn them on at https://login.tailscale.com/admin/dns (HTTPS Certificates), then run this again.",
    };
  }
  // What's served already decides the ports, so it's read before anything changes.
  const current = await exec("tailscale", ["serve", "status", "--json"]);
  const served = readServed(current, name, ports);
  if (served === null) {
    const said = current.output.trim().slice(0, 300) || `exit ${current.code}`;
    return {
      ok: false,
      code: "serve_unreadable",
      message: `heel couldn't read what Tailscale already serves here (\`tailscale serve status --json\`: ${said}), so it changed nothing. Check \`tailscale serve status\` first: if something else is on port 443 or 8443, use a free port instead, like 7443 or 7444, in both places below.\n${tailscaleByHand(name, ports, PREFERRED, configPath)}`,
    };
  }
  const configured = {
    approvals: tailnetPort(options.configured?.approvals ?? null, name),
    agents: tailnetPort(options.configured?.agents ?? null, name),
  };
  const chosen = chooseTailnetPorts(served, configured);
  if (!chosen.ok) {
    return { ok: false, code: chosen.code, message: refusalProblem(chosen, configPath) };
  }
  const tailnet = chosen.ports;
  const addresses = {
    approvals: tailnetAddress(name, tailnet.approvals),
    agents: tailnetAddress(name, tailnet.agents),
  };
  const blocked = options.precheck?.(addresses) ?? null;
  if (blocked !== null) return { ok: false, code: "blocked", message: blocked };
  for (const [plane, port, target] of [
    ["approvals", tailnet.approvals, ports.human],
    ["agents", tailnet.agents, ports.agent],
  ] as const) {
    // Already heel's from an earlier run: nothing to change.
    if (served.get(port) === plane) continue;
    const set = await exec("tailscale", [
      "serve",
      "--bg",
      `--https=${port}`,
      `http://127.0.0.1:${target}`,
    ]);
    if (set.code !== 0) {
      return {
        ok: false,
        code: "serve_failed",
        message: `\`tailscale serve --https=${port}\` failed: ${set.output.trim().slice(0, 300)}\n${tailscaleByHand(name, ports, tailnet, configPath)}`,
      };
    }
  }
  const taken = [PREFERRED.approvals, PREFERRED.agents].filter((p) => served.get(p) === "other");
  const moved = tailnet.approvals !== PREFERRED.approvals || tailnet.agents !== PREFERRED.agents;
  if (!moved || taken.length === 0) return { ok: true, addresses };
  return {
    ok: true,
    addresses,
    note: `Tailscale already serves something else on ${portsText(taken)}, so heel used ports ${tailnet.approvals} (approvals) and ${tailnet.agents} (agents).`,
  };
}

/** What Tailscale serves, when `tailscale serve status` ran and heel can read what it printed. */
function readServed(
  current: { code: number; output: string },
  name: string,
  ports: { agent: number; human: number },
): Map<number, ServedBy> | null {
  if (current.code === 0) return servedPorts(current.output, name, ports);
  return null;
}

/** `port 443`, or `ports 443 and 8443`. */
function portsText(taken: readonly number[]): string {
  if (taken.length > 1) return `ports ${taken.join(" and ")}`;
  return `port ${taken.join(" and ")}`;
}
