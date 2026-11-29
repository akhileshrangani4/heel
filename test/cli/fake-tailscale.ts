import type { CliIo } from "../../src/cli/common.ts";

const RUNNING = JSON.stringify({
  BackendState: "Running",
  Self: { DNSName: "heel-box.tail1234.ts.net." },
  CertDomains: ["heel-box.tail1234.ts.net"],
});

export const NAME = "heel-box.tail1234.ts.net";

type Served = { TCP?: Record<string, unknown>; Web?: Record<string, unknown> };

/** Tailnet ports proxied to local targets, as `tailscale serve status --json` shows them. */
export function serving(...entries: [port: number, target: string][]): Served {
  const config: Required<Served> = { TCP: {}, Web: {} };
  for (const [port, target] of entries) {
    config.TCP[port] = { HTTPS: true };
    config.Web[`${NAME}:${port}`] = { Handlers: { "/": { Proxy: target } } };
  }
  return config;
}

/**
 * A fake `tailscale` that keeps its serve config: `serve --bg` adds to it and
 * `serve status --json` shows it, so a second run sees what the first one did.
 * A string for `served` is printed as is.
 */
function startingState(served: Served | string): Served {
  if (typeof served === "string") return {};
  return structuredClone(served);
}

export function fakeTailscale(
  status: { code: number; output: string } = { code: 0, output: RUNNING },
  served: Served | string = {},
  serveFails = "",
) {
  const calls: string[][] = [];
  const state = startingState(served);
  const exec: NonNullable<CliIo["exec"]> = async (command, args) => {
    calls.push([command, ...args]);
    if (args[0] === "status") return status;
    if (args[1] === "status") {
      if (typeof served === "string") return { code: 0, output: served };
      return { code: 0, output: JSON.stringify(state) };
    }
    const port = /^--https=(\d+)$/.exec(args[2] ?? "")?.[1];
    if (args[1] === "--bg" && port !== undefined && args[3] !== undefined) {
      if (serveFails !== "") return { code: 1, output: serveFails };
      const entry = serving([Number(port), args[3]]);
      state.TCP = { ...state.TCP, ...entry.TCP };
      state.Web = { ...state.Web, ...entry.Web };
      return { code: 0, output: "" };
    }
    return { code: 1, output: `fake tailscale: unexpected ${args.join(" ")}` };
  };
  return { exec, calls, state };
}

/** The `tailscale serve --bg` commands a run made. */
export const serveCalls = (calls: string[][]) => calls.filter((c) => c.includes("--bg"));

/** Something that isn't heel, served on these tailnet ports. */
export const otherService = (...ports: number[]) =>
  serving(...ports.map((p): [number, string] => [p, "http://127.0.0.1:8123"]));
