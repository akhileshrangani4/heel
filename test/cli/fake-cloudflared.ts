import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { openStore } from "../../src/store/db.ts";
import { tempDir } from "../helpers/store.ts";

/** A stand-in for cloudflared and a heel home that uses it: no test runs the real one. */

export const TUNNEL_ID = "6ff42ae2-765d-4adf-8112-31c55c1551ef";

type Answer = { code: number; output: string };

export function fakeCloudflared(route?: (hostname: string) => Answer) {
  const calls: string[][] = [];
  const exec: NonNullable<CliIo["exec"]> = async (command, args) => {
    calls.push([command, ...args]);
    if (args[0] === "--version") return { code: 0, output: "cloudflared version 2026.3.0" };
    if (args[1] === "create") return { code: 0, output: JSON.stringify({ id: TUNNEL_ID }) };
    if (args[1] === "route") {
      const hostname = args[4] ?? "";
      return route?.(hostname) ?? { code: 0, output: `Added CNAME ${hostname} to this tunnel` };
    }
    return { code: 0, output: "" };
  };
  /** The `cloudflared tunnel <verb>` calls made so far. */
  const ran = (verb: "create" | "route" | "delete") => calls.filter((c) => c[2] === verb);
  return { exec, calls, ran };
}

/** A heel home set up on this computer by `heel init --yes`, with cloudflared signed in. */
export async function cloudflareHome(route?: (hostname: string) => Answer) {
  const home = join(tempDir("heel-init-cf-"), "home");
  const cert = join(tempDir("heel-cf-cert-"), "cert.pem");
  writeFileSync(cert, "not a real certificate\n");
  const cloudflared = fakeCloudflared(route);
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
  /** Runs `heel init` again with these arguments, with fresh output. */
  const init = async (...args: string[]) => {
    out.stdout = "";
    out.stderr = "";
    return main(["init", "--yes", ...args], io);
  };
  return { home, io, out, cloudflared, init };
}

/** A passkey made for `rpId`, as heel's store keeps it. */
export function addPasskey(home: string, rpId: string): void {
  const store = openStore(join(home, "heel.db"));
  store.sqlite.pragma("foreign_keys = OFF");
  store.sqlite
    .prepare(
      "INSERT INTO passkeys (id, org_id, user_id, public_key, counter, transports, rp_id, created_at) VALUES (?, 'org', 'user', x'00', 0, '[]', ?, 0)",
    )
    .run(`pk-${rpId}`, rpId);
  store.close();
}
