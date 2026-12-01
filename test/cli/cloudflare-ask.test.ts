import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initCloudflare } from "../../src/cli/cloudflare-init.ts";
import { EXIT } from "../../src/cli/common.ts";
import { cloudflareHome } from "./fake-cloudflared.ts";

/**
 * #384: in a terminal, a first Cloudflare setup asks whether agents on other
 * machines will connect; a setup that has a tunnel already is never asked.
 */

const FLAGS = { hostname: "heel.example.com", agentHostname: undefined, noAgentHostname: false };

async function run(home: Awaited<ReturnType<typeof cloudflareHome>>, answer: boolean) {
  const asked: string[] = [];
  const set = await initCloudflare(home.io, {
    home: home.home,
    configPath: join(home.home, "heel.yaml"),
    steps: [],
    flags: FLAGS,
    askYes: async (question) => {
      asked.push(question);
      return answer;
    },
    precheck: () => null,
  });
  return { set, asked };
}

describe("asking about agents on other machines (#384)", () => {
  it("routes the agent hostname beside the approval page on yes", async () => {
    const home = await cloudflareHome();
    const { set, asked } = await run(home, true);
    expect(asked).toEqual(["Will agents on other machines connect to this heel?"]);
    expect(set.ok && set.addresses.agents).toBe("https://heel-agents.example.com");
    expect(home.cloudflared.ran("route").map((call) => call.at(-1))).toEqual([
      "heel.example.com",
      "heel-agents.example.com",
    ]);
  });

  it("routes the approval page only on no", async () => {
    const home = await cloudflareHome();
    const { set, asked } = await run(home, false);
    expect(asked).toHaveLength(1);
    expect(set.ok && set.addresses.agents).toBeNull();
    expect(home.cloudflared.ran("route").map((call) => call.at(-1))).toEqual(["heel.example.com"]);
  });

  it("doesn't ask a setup that has its tunnel already", async () => {
    const home = await cloudflareHome();
    expect(await home.init("--approve-from", "cloudflare", "--hostname", "heel.example.com")).toBe(
      EXIT.ok,
    );
    const { set, asked } = await run(home, true);
    expect(asked).toEqual([]);
    expect(set.ok && set.addresses.agents).toBeNull();
  });
});
