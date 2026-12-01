import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { openStore } from "../../src/store/db.ts";
import { tempDir } from "../helpers/store.ts";

/**
 * #391: moving heel to a Cloudflare address when a passkey was made at
 * another one. The refusal changes nothing; the move says what changed.
 */

const TUNNEL_ID = "6ff42ae2-765d-4adf-8112-31c55c1551ef";
const CLOUDFLARE = [
  "init",
  "--yes",
  "--approve-from",
  "cloudflare",
  "--hostname",
  "heel.example.com",
];

function fakeCloudflared() {
  const calls: string[][] = [];
  const exec: NonNullable<CliIo["exec"]> = async (command, args) => {
    calls.push([command, ...args]);
    if (args[0] === "--version") return { code: 0, output: "cloudflared version 2026.3.0" };
    if (args[1] === "create") return { code: 0, output: JSON.stringify({ id: TUNNEL_ID }) };
    return { code: 0, output: "" };
  };
  const made = () => calls.filter((c) => c[2] === "create" || c[2] === "route").length;
  return { exec, calls, made };
}

/** A home from `heel init`, and a cloudflared login certificate's stand-in. */
async function setUp() {
  const home = join(tempDir("heel-init-move-"), "home");
  const cert = join(tempDir("heel-cf-cert-"), "cert.pem");
  writeFileSync(cert, "not a real certificate\n");
  const cloudflared = fakeCloudflared();
  const out = { stdout: "", stderr: "" };
  const io: CliIo = {
    env: { HEEL_HOME: home, TUNNEL_ORIGIN_CERT: cert },
    stdin: (async function* () {})(),
    stdout: { write: (t) => (out.stdout += t) },
    stderr: { write: (t) => (out.stderr += t) },
    exec: cloudflared.exec,
  };
  expect(await main(["init", "--yes"], io)).toBe(EXIT.ok);
  out.stdout = "";
  return { home, io, out, cloudflared };
}

/** A passkey made at `rpId`, the way `heel user enroll` leaves one. */
function addPasskey(home: string, rpId: string, keep = false) {
  const store = openStore(join(home, "heel.db"));
  store.sqlite.pragma("foreign_keys = OFF");
  store.sqlite
    .prepare(
      "INSERT INTO passkeys (id, org_id, user_id, public_key, counter, transports, rp_id, created_at) VALUES ('pk1', 'org', 'user', x'00', 0, '[]', ?, 0)",
    )
    .run(rpId);
  if (!keep) store.close();
  return store;
}

describe("heel init moving to a new address (#391)", () => {
  it("refuses before cloudflared makes anything or heel.yaml changes", async () => {
    const { home, io, out, cloudflared } = await setUp();
    addPasskey(home, "localhost");
    const before = readFileSync(join(home, "heel.yaml"), "utf8");
    expect(await main(CLOUDFLARE, io)).toBe(EXIT.failed);
    expect(out.stderr).toMatch(/passkey made for localhost.*--new-address/);
    expect(cloudflared.made()).toBe(0);
    expect(readFileSync(join(home, "heel.yaml"), "utf8")).toBe(before);
    expect(existsSync(join(home, "cloudflared.yml"))).toBe(false);
    expect(existsSync(join(home, "cloudflared"))).toBe(false);
  });

  it("refuses while heel is running with the database open", async () => {
    const { home, io, cloudflared } = await setUp();
    const store = addPasskey(home, "localhost", true);
    try {
      expect(await main(CLOUDFLARE, io)).toBe(EXIT.failed);
      expect(cloudflared.made()).toBe(0);
    } finally {
      store.close();
    }
  });

  it("with --new-address, moves and says so, not that nothing changed", async () => {
    const { home, io, out, cloudflared } = await setUp();
    addPasskey(home, "localhost");
    expect(await main([...CLOUDFLARE, "--new-address"], io)).toBe(EXIT.ok);
    expect(cloudflared.made()).toBe(3);
    expect(out.stdout).toContain(
      "Moved to https://heel.example.com. Old passkeys stop working: enroll with heel user enroll owner.",
    );
    expect(out.stdout).not.toContain("Nothing changed");
    expect(out.stdout).toMatch(/cloudflared\.yml +created/);
    expect(out.stdout).toMatch(/heel\.yaml +updated/);
  });

  it("says the move again when the tunnel is already there, and makes nothing twice", async () => {
    const { home, io, out, cloudflared } = await setUp();
    expect(await main(CLOUDFLARE, io)).toBe(EXIT.ok);
    addPasskey(home, "localhost");
    out.stdout = "";
    expect(await main([...CLOUDFLARE, "--new-address"], io)).toBe(EXIT.ok);
    expect(cloudflared.calls.filter((c) => c[2] === "create")).toHaveLength(1);
    expect(out.stdout).toContain("Moved to https://heel.example.com.");
    expect(out.stdout).not.toContain("Nothing changed");
  });

  it("says nothing changed only when nothing did", async () => {
    const { io, out } = await setUp();
    expect(await main(CLOUDFLARE, io)).toBe(EXIT.ok);
    expect(out.stdout).not.toContain("Nothing changed");
    expect(out.stdout).not.toContain("Moved to");
    out.stdout = "";
    expect(await main(CLOUDFLARE, io)).toBe(EXIT.ok);
    expect(out.stdout).toContain("Already set up. Nothing changed.");
  });
});
