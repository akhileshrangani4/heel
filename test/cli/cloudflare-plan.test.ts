import { describe, expect, it } from "vitest";
import {
  chooseAgentHostname,
  cloudflaredConfig,
  existingTunnel,
  planTunnel,
} from "../../src/cli/cloudflare.ts";

/** #384: which agent hostname heel init settles on, and what it does about the tunnel. */

const AGENTS = "heel-agents.example.com";
const choose = (over: Partial<Parameters<typeof chooseAgentHostname>[0]>) =>
  chooseAgentHostname({
    flag: undefined,
    none: false,
    current: null,
    first: true,
    canAsk: false,
    sibling: AGENTS,
    ...over,
  });

const TUNNEL = {
  tunnelId: "6ff42ae2-765d-4adf-8112-31c55c1551ef",
  credentialsFile: "/heel/cloudflared/heel-abc123.json",
  hostname: "heel.example.com",
};
const PORTS = { agent: 7300, human: 7301 };

describe("choosing the agent hostname", () => {
  it("takes --agent-hostname or --no-agent-hostname over what heel.yaml has", () => {
    expect(choose({ flag: "x-agents.example.com", current: AGENTS })).toEqual({
      kind: "set",
      agentHostname: "x-agents.example.com",
    });
    expect(choose({ none: true, current: AGENTS, canAsk: true })).toEqual({
      kind: "set",
      agentHostname: null,
    });
  });

  it("keeps what heel.yaml has when neither is given, so a rerun changes nothing", () => {
    expect(choose({ current: AGENTS, first: false, canAsk: true })).toEqual({
      kind: "set",
      agentHostname: AGENTS,
    });
    expect(choose({ current: null, first: false, canAsk: true })).toEqual({
      kind: "set",
      agentHostname: null,
    });
  });

  it("gives a first setup approvals only, and asks first in a terminal", () => {
    expect(choose({})).toEqual({ kind: "set", agentHostname: null });
    expect(choose({ canAsk: true })).toEqual({ kind: "ask", ifYes: AGENTS });
  });
});

describe("planning the tunnel", () => {
  const existing = (agentHostname: string | null) => ({ ...TUNNEL, agentHostname });
  const plan = (over: Partial<Parameters<typeof planTunnel>[0]>) =>
    planTunnel({
      existing: existing(null),
      hostname: "heel.example.com",
      agentHostname: null,
      configured: null,
      reroute: false,
      ...over,
    });

  it("makes a tunnel when there is none for this approval hostname", () => {
    expect(plan({ existing: null })).toEqual({ kind: "create" });
    expect(plan({ hostname: "other.example.com" })).toEqual({ kind: "create" });
  });

  it("routes an added hostname on the tunnel it has, and again when --agent-hostname names it", () => {
    const reuse = { kind: "reuse", tunnel: existing(null), dropped: null };
    expect(plan({ agentHostname: AGENTS })).toEqual({ ...reuse, route: AGENTS });
    const both = { kind: "reuse", tunnel: existing(AGENTS), dropped: null };
    expect(plan({ existing: existing(AGENTS), agentHostname: AGENTS })).toEqual({
      ...both,
      route: null,
    });
    expect(plan({ existing: existing(AGENTS), agentHostname: AGENTS, reroute: true })).toEqual({
      ...both,
      route: AGENTS,
    });
  });

  it("names the hostname it drops, from the ingress or from heel.yaml", () => {
    expect(plan({ existing: existing(AGENTS) })).toMatchObject({ route: null, dropped: AGENTS });
    expect(plan({ configured: AGENTS })).toMatchObject({ route: null, dropped: AGENTS });
    expect(plan({})).toMatchObject({ route: null, dropped: null });
  });
});

describe("reading the cloudflared.yml heel wrote", () => {
  it("reads back both kinds of config heel writes", () => {
    for (const agentHostname of [AGENTS, null]) {
      const text = cloudflaredConfig({ ...TUNNEL, agentHostname, ports: PORTS });
      expect(existingTunnel(text)).toEqual({ ...TUNNEL, agentHostname });
    }
  });

  it("is null for a file that isn't one", () => {
    expect(existingTunnel("tunnel: [")).toBeNull();
    expect(existingTunnel("tunnel: abc\n")).toBeNull();
    expect(existingTunnel("tunnel: a\ncredentials-file: b\ningress:\n  - service: x\n")).toBeNull();
  });
});
