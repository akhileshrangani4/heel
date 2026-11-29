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

/**
 * The tailnet ports for heel's two planes. An address heel.yaml already has on
 * this machine stays (a passkey is tied to it); then a port Tailscale already
 * serves that plane on (a rerun); then 443 for approvals and 8443 for agents;
 * then the first free port from 7443. Never a port something else serves.
 */
export function chooseTailnetPorts(
  served: ReadonlyMap<number, ServedBy>,
  configured: { approvals: number | null; agents: number | null },
):
  | { ok: true; ports: TailnetPorts }
  | { ok: false; why: "none" | "taken" | "same"; plane: "approvals" | "agents"; port: number } {
  const pick = (plane: "approvals" | "agents", not: number | null): number | null => {
    const ours = [...served]
      .filter(([port, by]) => by === plane && port !== not)
      .map(([port]) => port)
      .sort((a, b) => a - b);
    if (ours.length > 0)
      return ours.includes(PREFERRED[plane]) ? PREFERRED[plane] : (ours[0] ?? null);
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
