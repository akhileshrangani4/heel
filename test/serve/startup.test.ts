import { describe, expect, it } from "vitest";
import { startupBanner } from "../../src/cli/commands/serve.ts";
import { MASTER_KEY_ENV } from "../../src/vault/key.ts";
import { captureLogger } from "../helpers/log.ts";
import { boot, configIn, newKey } from "../helpers/serve.ts";
import { tempDir } from "../helpers/store.ts";

describe("what heel says at startup (T8)", () => {
  it("warns when no rules are loaded, since every call is then denied", async () => {
    const { logger, output } = captureLogger();
    await boot(configIn(tempDir("heel-boot-")), { [MASTER_KEY_ENV]: newKey() }, logger);
    expect(output()).toContain('"code":"no_rules"');
    expect(output()).toContain("every call is denied");
  });

  it("prints where to approve and where agents connect", () => {
    const banner = startupBanner(new URL("http://localhost:7301"), {
      agent: { state: "listening", url: "http://127.0.0.1:7300" },
      human: { state: "listening", url: "http://127.0.0.1:7301" },
    });
    expect(banner).toContain("  Approve at  http://localhost:7301\n");
    expect(banner).toContain("  Agent URL   http://127.0.0.1:7300/mcp\n");
    const server = startupBanner(
      new URL("https://heel.example.com"),
      {
        agent: { state: "listening", url: "http://127.0.0.1:7300" },
        human: { state: "listening", url: "http://127.0.0.1:7301" },
      },
      new URL("https://heel-agents.example.com"),
    );
    expect(server).toContain("  Agent URL   https://heel-agents.example.com/mcp\n");
    const refused = startupBanner(new URL("http://heel.example.com"), {
      agent: { state: "refused", reason: "vault unavailable" },
      human: { state: "refused", reason: "public_url must be https" },
    });
    expect(refused).toContain("  Approve at  off (public_url must be https)\n");
    expect(refused).toContain("  Agent URL   off (vault unavailable)\n");
  });
});
