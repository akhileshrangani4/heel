import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listenPorts, writeAddresses } from "../../src/cli/approve-from.ts";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { openStore } from "../../src/store/db.ts";
import { ensureInstall, ensureLocalOwner } from "../../src/store/install.ts";
import { tempDir } from "../helpers/store.ts";
import { fakeTailscale, NAME, otherService, serveCalls } from "./fake-tailscale.ts";

/**
 * Roadmap 2.7: heel init --approve-from settles where the owner approves,
 * before a passkey exists. Tailscale serves both planes on the tailnet.
 */

function initIo(home: string, exec: NonNullable<CliIo["exec"]>) {
  const out = { stdout: "", stderr: "" };
  const io: CliIo = {
    env: { HEEL_HOME: home },
    stdin: (async function* () {})(),
    stdout: { write: (t) => (out.stdout += t) },
    stderr: { write: (t) => (out.stderr += t) },
    exec,
  };
  return { io, out };
}

describe("approving over Tailscale (2.7)", () => {
  it("writes both addresses into heel.yaml once, and won't change one already set", () => {
    const path = join(tempDir("heel-approve-"), "heel.yaml");
    writeFileSync(path, "# mine\nlisten:\n  agent: 127.0.0.1:7400\n  human: 127.0.0.1:7401\n");
    expect(listenPorts(readFileSync(path, "utf8"))).toEqual({ agent: 7400, human: 7401 });
    const addresses = { approvals: "https://a.ts.net", agents: "https://a.ts.net:8443" };
    expect(writeAddresses(path, addresses)).toEqual({ ok: true, changed: true });
    const text = readFileSync(path, "utf8");
    expect(text).toContain("# mine");
    expect(text).toContain("public_url: https://a.ts.net");
    expect(text).toContain("agent_public_url: https://a.ts.net:8443");
    expect(text).toContain("A passkey only works on the address it was made on");
    expect(writeAddresses(path, addresses)).toEqual({ ok: true, changed: false });
    const moved = writeAddresses(path, { ...addresses, approvals: "https://b.ts.net" });
    expect(moved.ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("heel init --approve-from tailscale sets heel up with its tailnet addresses", async () => {
    const home = join(tempDir("heel-init-ts-"), "home");
    let stdout = "";
    let stderr = "";
    const io: CliIo = {
      env: { HEEL_HOME: home },
      stdin: (async function* () {})(),
      stdout: { write: (t) => (stdout += t) },
      stderr: { write: (t) => (stderr += t) },
      exec: fakeTailscale().exec,
    };
    expect(await main(["init", "--yes", "--approve-from", "tailscale"], io)).toBe(EXIT.ok);
    expect(stdout).toMatch(/Approve +https:\/\/heel-box\.tail1234\.ts\.net\n/);
    expect(stdout).toContain("https://heel-box.tail1234.ts.net:8443/mcp");
    expect(readFileSync(join(home, "heel.yaml"), "utf8")).toContain(
      "public_url: https://heel-box.tail1234.ts.net",
    );

    const offline: CliIo = { ...io, exec: fakeTailscale({ code: 127, output: "" }).exec };
    const other = join(tempDir("heel-init-ts-"), "home");
    expect(
      await main(["init", "--yes", "--approve-from", "tailscale"], {
        ...offline,
        env: { HEEL_HOME: other },
      }),
    ).toBe(EXIT.failed);
    expect(stderr).toMatch(/Tailscale isn't installed/);
    expect(await main(["init", "--yes", "--approve-from", "pigeon"], io)).toBe(EXIT.usage);
  });

  it("heel init moves past a taken 443, says which ports it used, and reruns unchanged", async () => {
    const home = join(tempDir("heel-init-ts-"), "home");
    const tailscale = fakeTailscale(undefined, otherService(443, 8443));
    const { io, out } = initIo(home, tailscale.exec);
    expect(await main(["init", "--yes", "--approve-from", "tailscale"], io)).toBe(EXIT.ok);
    expect(out.stderr).toBe(
      "heel: Tailscale already serves something else on ports 443 and 8443, so heel used ports 7443 (approvals) and 7444 (agents).\n",
    );
    expect(out.stdout).toMatch(new RegExp(`Approve +https://${NAME}:7443\\n`));
    expect(out.stdout).toContain(`https://${NAME}:7444/mcp`);
    const yaml = readFileSync(join(home, "heel.yaml"), "utf8");
    expect(yaml).toContain(`public_url: https://${NAME}:7443`);
    expect(yaml).toContain(`agent_public_url: https://${NAME}:7444`);
    expect(tailscale.state.Web?.[`${NAME}:443`]).toEqual(otherService(443).Web?.[`${NAME}:443`]);

    tailscale.calls.length = 0;
    expect(await main(["init", "--yes", "--approve-from", "tailscale"], io)).toBe(EXIT.ok);
    expect(serveCalls(tailscale.calls)).toEqual([]);
    expect(readFileSync(join(home, "heel.yaml"), "utf8")).toBe(yaml);
  });

  it("heel init reruns on 443 and 8443 without serving again", async () => {
    const home = join(tempDir("heel-init-ts-"), "home");
    const tailscale = fakeTailscale();
    const { io, out } = initIo(home, tailscale.exec);
    expect(await main(["init", "--yes", "--approve-from", "tailscale"], io)).toBe(EXIT.ok);
    expect(serveCalls(tailscale.calls)).toHaveLength(2);
    const yaml = readFileSync(join(home, "heel.yaml"), "utf8");
    tailscale.calls.length = 0;
    expect(await main(["init", "--yes", "--approve-from", "tailscale"], io)).toBe(EXIT.ok);
    expect(serveCalls(tailscale.calls)).toEqual([]);
    expect(out.stderr).toBe("");
    expect(readFileSync(join(home, "heel.yaml"), "utf8")).toBe(yaml);
  });

  it("treats the same address with a trailing slash as the same, and keeps a user's comment", () => {
    const path = join(tempDir("heel-approve-"), "heel.yaml");
    writeFileSync(path, "# my address\npublic_url: https://a.ts.net/\n");
    const addresses = { approvals: "https://a.ts.net", agents: "https://a.ts.net:8443" };
    expect(writeAddresses(path, addresses)).toEqual({ ok: true, changed: true });
    const text = readFileSync(path, "utf8");
    expect(text).toContain("# my address");
    expect(text).toContain("agent_public_url: https://a.ts.net:8443");
    expect(listenPorts("listen:\n  human: 127.0.0.1:99999\n")).toEqual({
      agent: 7300,
      human: 7301,
    });
  });

  it("won't move a heel that has a passkey unless told to, and prints no next steps when it stops", async () => {
    const home = join(tempDir("heel-init-pk-"), "home");
    let stdout = "";
    let stderr = "";
    const io: CliIo = {
      env: { HEEL_HOME: home },
      stdin: (async function* () {})(),
      stdout: { write: (t) => (stdout += t) },
      stderr: { write: (t) => (stderr += t) },
      exec: fakeTailscale().exec,
    };
    // A heel set up on this computer, with a passkey made there.
    expect(await main(["init", "--yes"], io)).toBe(EXIT.ok);
    const store = openStore(join(home, "heel.db"));
    const { orgId } = ensureInstall(store.db, new Date());
    const userId = ensureLocalOwner(store.db, orgId, new Date());
    store.sqlite
      .prepare(
        "INSERT INTO passkeys (id, org_id, user_id, public_key, counter, transports, rp_id, created_at) VALUES ('pk', ?, ?, x'00', 0, '[]', 'localhost', 0)",
      )
      .run(orgId, userId);
    store.close();
    stdout = "";
    const tailscale = fakeTailscale();
    expect(
      await main(["init", "--yes", "--approve-from", "tailscale"], { ...io, exec: tailscale.exec }),
    ).toBe(EXIT.failed);
    expect(stderr).toMatch(/already has a passkey made for localhost.*--new-address/);
    expect(stdout).not.toContain("Next");
    expect(serveCalls(tailscale.calls)).toEqual([]);
    stdout = "";
    expect(await main(["init", "--yes", "--approve-from", "tailscale", "--new-address"], io)).toBe(
      EXIT.ok,
    );
    expect(stdout).toContain("Moved to https://");
    expect(stdout).toMatch(/heel\.yaml +updated/);
    expect(stdout).not.toContain("Nothing changed");
  });
});
