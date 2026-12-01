import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { loadConfig } from "../../src/config/load.ts";
import { addPasskey, cloudflareHome, TUNNEL_ID } from "./fake-cloudflared.ts";

/**
 * #384: a Cloudflare tunnel routes only the approval page unless agents on
 * other machines connect, and an existing setup switches either way without
 * a new tunnel or a new passkey.
 */

const CLOUDFLARE = ["--approve-from", "cloudflare", "--hostname", "heel.example.com"];
const ADD = ["--agent-hostname", "heel-agents.example.com"];
const NOTE =
  "heel: heel-agents.example.com is no longer routed to heel. cloudflared can't delete DNS records, so delete the CNAME record heel-agents.example.com in Cloudflare (your domain, DNS, Records). Until then that name reaches the tunnel, which answers 404.\n";

const read = (home: string, file: string) => readFileSync(join(home, file), "utf8");

describe("an approval-only Cloudflare tunnel (#384)", () => {
  it("is what a first setup gets: one route, no agent address, and heel loads it", async () => {
    const { home, out, cloudflared, init } = await cloudflareHome();
    expect(await init(...CLOUDFLARE)).toBe(EXIT.ok);
    expect(cloudflared.ran("route")).toEqual([
      ["cloudflared", "tunnel", "route", "dns", TUNNEL_ID, "heel.example.com"],
    ]);
    expect(read(home, "cloudflared.yml")).not.toContain("127.0.0.1:7300");
    expect(read(home, "heel.yaml")).not.toContain("agent_public_url");
    expect(read(home, "heel.yaml")).toContain("# Where you approve, set by heel init.\n");
    expect(read(home, "heel.yaml")).not.toContain("where agents connect");
    const loaded = loadConfig({ file: join(home, "heel.yaml"), home, explicit: true });
    if (!loaded.ok) throw new Error(loaded.message);
    expect(String(loaded.config.publicUrl)).toBe("https://heel.example.com/");
    expect(loaded.config.agentPublicUrl).toBeNull();
    expect(out.stdout).toMatch(/Agents +on this computer only\n/);
    expect(out.stdout).toContain("heel agent add claude-code --client claude-code");
    expect(out.stdout).toContain("useheel.dev/docs/approvals#cloudflare-access");
    expect(out.stdout).toMatch(/Start heel +heel start\n/);
    expect(out.stderr).toBe("");
  });

  it("drops the agent hostname from a setup that has one, keeping the tunnel and the passkey", async () => {
    const { home, out, cloudflared, init } = await cloudflareHome();
    expect(await init(...CLOUDFLARE, ...ADD)).toBe(EXIT.ok);
    addPasskey(home, "heel.example.com");
    const made = cloudflared.calls.length;
    expect(await init(...CLOUDFLARE, "--no-agent-hostname")).toBe(EXIT.ok);
    expect(cloudflared.calls.slice(made)).toEqual([]);
    expect(out.stderr).toBe(NOTE);
    expect(read(home, "cloudflared.yml")).toContain(`tunnel: ${TUNNEL_ID}`);
    expect(read(home, "cloudflared.yml")).not.toContain("heel-agents.example.com");
    expect(read(home, "heel.yaml")).not.toContain("agent_public_url");
    expect(read(home, "heel.yaml")).toContain("public_url: https://heel.example.com");
    expect(out.stdout).not.toContain("Moved to");
    expect(out.stdout).toMatch(/cloudflared\.yml +updated/);
    expect(out.stdout).toMatch(/Restart heel +heel restart\n/);
    // Run again as it was, then as it is now: nothing left to do, and no note.
    for (const args of [[...CLOUDFLARE, "--no-agent-hostname"], CLOUDFLARE]) {
      expect(await init(...args)).toBe(EXIT.ok);
      expect(out.stdout).toContain("Already set up. Nothing changed.");
      expect(out.stdout).toContain("useheel.dev/docs/approvals#cloudflare-access");
      expect(out.stderr).toBe("");
    }
    expect(cloudflared.calls.slice(made)).toEqual([]);
  });

  it("adds the agent hostname to an approval-only setup on the tunnel it has", async () => {
    const { home, out, cloudflared, init } = await cloudflareHome();
    expect(await init(...CLOUDFLARE)).toBe(EXIT.ok);
    addPasskey(home, "heel.example.com");
    const made = cloudflared.calls.length;
    expect(await init(...CLOUDFLARE, ...ADD)).toBe(EXIT.ok);
    expect(cloudflared.calls.slice(made)).toEqual([
      ["cloudflared", "--version"],
      ["cloudflared", "tunnel", "route", "dns", TUNNEL_ID, "heel-agents.example.com"],
    ]);
    expect(cloudflared.ran("create")).toHaveLength(1);
    expect(read(home, "cloudflared.yml")).toContain(
      "  - hostname: heel-agents.example.com\n    service: http://127.0.0.1:7300\n",
    );
    expect(read(home, "heel.yaml")).toContain("agent_public_url: https://heel-agents.example.com");
    expect(out.stdout).toMatch(/Agents +https:\/\/heel-agents\.example\.com\/mcp\n/);
    expect(out.stdout).toMatch(/Restart heel +heel restart\n/);
    expect(out.stdout).not.toContain("Moved to");
    const now = cloudflared.calls.length;
    expect(await init(...CLOUDFLARE)).toBe(EXIT.ok);
    expect(out.stdout).toContain("Already set up. Nothing changed.");
    expect(out.stderr).toBe("");
    expect(cloudflared.calls.slice(now)).toEqual([]);
  });

  it("routes a named agent hostname again on a rerun, in case its DNS record went, and changes nothing", async () => {
    const routed = new Set<string>();
    const { out, cloudflared, init } = await cloudflareHome((hostname) => {
      // What cloudflared prints for a record that already points at this tunnel (cfapi/hostname.go).
      if (routed.has(hostname)) {
        return { code: 0, output: `${hostname} is already configured to route to your tunnel` };
      }
      routed.add(hostname);
      return { code: 0, output: `Added CNAME ${hostname} which will route to this tunnel` };
    });
    expect(await init(...CLOUDFLARE, ...ADD)).toBe(EXIT.ok);
    const made = cloudflared.calls.length;
    expect(await init(...CLOUDFLARE, ...ADD)).toBe(EXIT.ok);
    expect(cloudflared.calls.slice(made)).toEqual([
      ["cloudflared", "--version"],
      ["cloudflared", "tunnel", "route", "dns", TUNNEL_ID, "heel-agents.example.com"],
    ]);
    expect(out.stdout).toContain("Already set up. Nothing changed.");
    expect(out.stdout).toMatch(/Start heel +heel start\n/);
    expect(out.stderr).toBe("");
  });

  it("changes nothing when routing the added hostname fails, and keeps the tunnel", async () => {
    const { home, out, cloudflared, init } = await cloudflareHome((hostname) => {
      if (hostname === "heel-agents.example.com") {
        return { code: 1, output: "An A, AAAA, or CNAME record with that host already exists." };
      }
      return { code: 0, output: `Added CNAME ${hostname} to this tunnel` };
    });
    expect(await init(...CLOUDFLARE)).toBe(EXIT.ok);
    const before = { tunnel: read(home, "cloudflared.yml"), config: read(home, "heel.yaml") };
    expect(await init(...CLOUDFLARE, ...ADD)).toBe(EXIT.failed);
    expect(out.stderr).toContain(
      "`cloudflared tunnel route dns` for heel-agents.example.com failed",
    );
    expect(out.stderr).toContain("heel changed nothing.");
    expect(out.stdout).not.toContain("Next");
    expect(cloudflared.ran("delete")).toEqual([]);
    expect(read(home, "cloudflared.yml")).toBe(before.tunnel);
    expect(read(home, "heel.yaml")).toBe(before.config);
  });

  it("finishes a switch done half by hand: the ingress kept a hostname heel.yaml dropped", async () => {
    const { home, out, init } = await cloudflareHome();
    expect(await init(...CLOUDFLARE, ...ADD)).toBe(EXIT.ok);
    const config = read(home, "heel.yaml").replace(/agent_public_url: .*\n/, "");
    writeFileSync(join(home, "heel.yaml"), config);
    expect(await init(...CLOUDFLARE)).toBe(EXIT.ok);
    expect(out.stderr).toBe(NOTE);
    expect(read(home, "cloudflared.yml")).not.toContain("heel-agents.example.com");
    expect(read(home, "heel.yaml")).toBe(config);
    expect(out.stdout).toMatch(/Restart heel +heel restart\n/);
  });

  it("refuses flags that contradict each other or don't go with the choice", async () => {
    const { home, cloudflared, init } = await cloudflareHome();
    const before = read(home, "heel.yaml");
    expect(await init(...CLOUDFLARE, ...ADD, "--no-agent-hostname")).toBe(EXIT.usage);
    expect(await init("--approve-from", "tailscale", "--no-agent-hostname")).toBe(EXIT.usage);
    expect(await init("--approve-from", "this-computer", ...ADD)).toBe(EXIT.usage);
    expect(cloudflared.calls).toEqual([]);
    expect(read(home, "heel.yaml")).toBe(before);
    expect(existsSync(join(home, "cloudflared.yml"))).toBe(false);
  });
});
