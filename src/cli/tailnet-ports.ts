/**
 * Which tailnet ports heel's two planes go on, from what Tailscale already
 * serves on this machine and what heel.yaml already says.
 */

/** What a tailnet port of this machine serves: one of heel's planes, or something else. */
export type ServedBy = "approvals" | "agents" | "other";

/** Each plane's preferred tailnet port; past those, heel tries 7443 up to 7499. */
export const PREFERRED = { approvals: 443, agents: 8443 } as const;
const SPARE_PORTS = Array.from({ length: 57 }, (_, i) => 7443 + i);

export type TailnetPorts = { approvals: number; agents: number };

/** Why heel found no port for a plane: none free, both planes on one, or one taken. */
export type PortsRefusal = {
  ok: false;
  why: "none" | "taken" | "same";
  plane: "approvals" | "agents";
  port: number;
};

/**
 * The tailnet ports for heel's two planes. An address heel.yaml already has on
 * this machine stays (a passkey is tied to it); then a port Tailscale already
 * serves that plane on (a rerun); then 443 for approvals and 8443 for agents;
 * then the first free port from 7443. Never a port something else serves.
 */
export function chooseTailnetPorts(
  served: ReadonlyMap<number, ServedBy>,
  configured: { approvals: number | null; agents: number | null },
): { ok: true; ports: TailnetPorts } | PortsRefusal {
  const pick = (plane: "approvals" | "agents", not: number | null): number | null => {
    const ours = [...served]
      .filter(([port, by]) => by === plane && port !== not)
      .map(([port]) => port)
      .sort((a, b) => a - b);
    if (ours.includes(PREFERRED[plane])) return PREFERRED[plane];
    if (ours.length > 0) return ours[0] ?? null;
    return [PREFERRED[plane], ...SPARE_PORTS].find((p) => p !== not && !served.has(p)) ?? null;
  };
  const approvals = configured.approvals ?? pick("approvals", configured.agents);
  if (approvals === null) return { ok: false, why: "none", plane: "approvals", port: 0 };
  const agents = configured.agents ?? pick("agents", approvals);
  if (agents === null) return { ok: false, why: "none", plane: "agents", port: 0 };
  if (approvals === agents) return { ok: false, why: "same", plane: "agents", port: agents };
  for (const [plane, port] of [
    ["approvals", approvals],
    ["agents", agents],
  ] as const) {
    const by = served.get(port);
    if (by !== undefined && by !== plane) return { ok: false, why: "taken", plane, port };
  }
  return { ok: true, ports: { approvals, agents } };
}

const CONFIG_KEY = { approvals: "public_url", agents: "agent_public_url" } as const;
const MOVING = {
  approvals:
    "a passkey only works on the address it was made on, so moving it means making your passkey again",
  agents: "moving it means adding heel to your agents again",
} as const;

/** What to do when heel found no port for a plane. */
export function refusalProblem(refusal: PortsRefusal, configPath: string): string {
  if (refusal.why === "none") {
    return `Tailscale already serves something on ports 443, 8443 and 7443 to 7499 of this machine, so heel found no free port for ${refusal.plane}. See \`tailscale serve status\`, free a port (\`tailscale serve --https=<port> off\`), then run this again.`;
  }
  const moving = MOVING[refusal.plane];
  if (refusal.why === "same") {
    return `${configPath} has public_url and agent_public_url on the same port, ${refusal.port}, and heel's two planes need a port each. Put agent_public_url on another port yourself (${moving}), then run this again.`;
  }
  const key = CONFIG_KEY[refusal.plane];
  return `${configPath} has ${key} on port ${refusal.port}, but Tailscale serves something else there, and heel won't replace it. See \`tailscale serve status\`; free the port (\`tailscale serve --https=${refusal.port} off\`) and run this again. heel won't move ${key} itself: ${moving}.`;
}
