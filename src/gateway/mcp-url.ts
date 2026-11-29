import type { ListenAddress } from "../config/schema.ts";

/** Pure: the MCP URL an agent should be given, from the agent plane's listen address. */
export function agentMcpUrl(listen: ListenAddress, publicUrl: URL | null = null): string {
  // Code mode (bare /mcp) runs on every host, so that's what an agent gets: two tools,
  // however many accounts are connected. `?tools=direct` stays for clients that want one tool each.
  if (publicUrl !== null) return new URL("mcp", publicUrl.href.replace(/\/?$/, "/")).href;
  return `http://${urlHost(listen.host)}:${listen.port}/mcp`;
}

function urlHost(host: string): string {
  // A wildcard listen address (a container) is reached at localhost, not 0.0.0.0.
  if (host === "0.0.0.0" || host === "::") return "localhost";
  if (host.includes(":")) return `[${host}]`;
  return host;
}
