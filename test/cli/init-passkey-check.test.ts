import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { passkeyCheck } from "../../src/cli/approve-from.ts";
import { EXIT } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { tempDir } from "../helpers/store.ts";
import { addPasskey, cloudflareHome } from "./fake-cloudflared.ts";
import { fakeTailscale, serveCalls } from "./fake-tailscale.ts";

/** heel init can't tell whether a move orphans a passkey it can't read, so it doesn't move (#384). */

const CLOUDFLARE = ["--approve-from", "cloudflare", "--hostname", "heel.example.com"];
const AT = { approvals: "https://heel.example.com", agents: "https://heel-agents.example.com" };

describe("heel init with a database it can't read", () => {
  it("tells a passkey made elsewhere from one it can't read, and passes with none", () => {
    const home = tempDir("heel-pk-check-");
    const db = join(home, "heel.db");
    const here = "https://heel.example.com";
    expect(passkeyCheck(db, AT, here)).toEqual({ ok: true });
    addPasskey(home, "heel.example.com");
    expect(passkeyCheck(db, AT, here)).toEqual({ ok: true });
    expect(passkeyCheck(db, { ...AT, approvals: "https://other.example.com" }, here)).toMatchObject(
      { ok: false, code: "passkey_elsewhere" },
    );
    writeFileSync(db, "not a database");
    expect(passkeyCheck(db, AT, here)).toMatchObject({ ok: false, code: "database_unreadable" });
  });

  it("doesn't count passkeys an earlier move retired", () => {
    const home = tempDir("heel-pk-retired-");
    const db = join(home, "heel.db");
    addPasskey(home, "localhost");
    addPasskey(home, "heel.example.com");
    // Same address: nothing moves, so the localhost passkey, retired already, doesn't stop it.
    expect(passkeyCheck(db, AT, "https://heel.example.com")).toEqual({ ok: true });
    // Moving on: only the passkey that works today is named.
    const moved = passkeyCheck(
      db,
      { ...AT, approvals: "https://other.example.com" },
      "https://heel.example.com",
    );
    expect(moved).toMatchObject({ ok: false, code: "passkey_elsewhere" });
    if (!moved.ok) expect(moved.message).toContain("made for heel.example.com,");
    // From localhost (no public_url yet), a localhost passkey still blocks a move.
    expect(passkeyCheck(db, AT, null)).toMatchObject({ ok: false, code: "passkey_elsewhere" });
  });

  it("drops the agents' address with only retired localhost passkeys besides the working one", async () => {
    const { home, out, init } = await cloudflareHome();
    // Made at localhost, then moved with --new-address and a new passkey made there.
    addPasskey(home, "localhost");
    const agents = ["--agent-hostname", "heel-agents.example.com"];
    expect(await init(...CLOUDFLARE, ...agents, "--new-address")).toBe(EXIT.ok);
    addPasskey(home, "heel.example.com");
    expect(await init(...CLOUDFLARE, "--no-agent-hostname")).toBe(EXIT.ok);
    expect(out.stderr).not.toContain("--new-address");
    expect(readFileSync(join(home, "heel.yaml"), "utf8")).not.toContain("agent_public_url");
  });

  it("refuses a Cloudflare setup before cloudflared runs, and says why", async () => {
    const { home, out, cloudflared, init } = await cloudflareHome();
    const db = join(home, "heel.db");
    writeFileSync(db, "not a database");
    const before = readFileSync(join(home, "heel.yaml"), "utf8");
    expect(await init(...CLOUDFLARE)).toBe(EXIT.failed);
    expect(out.stderr).toContain(`heel couldn't read its passkeys in ${db}: `);
    expect(out.stderr).toContain("It changed nothing");
    expect(out.stderr).toContain("--new-address");
    expect(out.stdout).not.toContain("Next");
    expect(cloudflared.calls).toEqual([]);
    expect(readFileSync(join(home, "heel.yaml"), "utf8")).toBe(before);
    expect(existsSync(join(home, "cloudflared.yml"))).toBe(false);
  });

  it("refuses a Tailscale setup before tailscale serve runs", async () => {
    const home = join(tempDir("heel-init-ts-"), "home");
    const tailscale = fakeTailscale();
    const out = { stdout: "", stderr: "" };
    const io = {
      env: { HEEL_HOME: home },
      stdin: (async function* () {})(),
      stdout: { write: (t: string) => (out.stdout += t) },
      stderr: { write: (t: string) => (out.stderr += t) },
      exec: tailscale.exec,
    };
    expect(await main(["init", "--yes"], io)).toBe(EXIT.ok);
    writeFileSync(join(home, "heel.db"), "not a database");
    const before = readFileSync(join(home, "heel.yaml"), "utf8");
    expect(await main(["init", "--yes", "--approve-from", "tailscale"], io)).toBe(EXIT.failed);
    expect(out.stderr).toContain("heel couldn't read its passkeys in");
    expect(serveCalls(tailscale.calls)).toEqual([]);
    expect(readFileSync(join(home, "heel.yaml"), "utf8")).toBe(before);
  });

  it("goes ahead with --new-address, without claiming a passkey moved", async () => {
    const { home, out, init } = await cloudflareHome();
    writeFileSync(join(home, "heel.db"), "not a database");
    expect(await init(...CLOUDFLARE, "--new-address")).toBe(EXIT.ok);
    expect(out.stdout).toMatch(/Approve +https:\/\/heel\.example\.com\n/);
    expect(out.stdout).not.toContain("Moved to");
  });
});
