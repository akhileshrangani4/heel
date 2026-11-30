import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import type { SandboxProbe } from "../../src/runner/index.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { testStore } from "../helpers/store.ts";

/** `heel account list`, `heel status` and `heel account set --bin` for a CLI whose binary moved. */

function cellarGh(prefix: string, version: string): string {
  const bin = join(prefix, "Cellar", "gh", version, "bin", "gh");
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(bin, "#!/bin/sh\n");
  chmodSync(bin, 0o755);
  return bin;
}

function handler() {
  const t = testStore();
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  const ready: SandboxProbe = { ok: true, host: {} as never };
  return createAdminHandler({
    db: t.db,
    orgId: t.orgId,
    vault,
    version: "test",
    publicUrl: new URL("https://heel.example.com"),
    sandbox: () => ready,
  });
}

describe("a CLI account's binary, as the owner sees it", () => {
  it("I-34: lists a missing binary with the command that fixes it, and clears once set", () => {
    const prefix = realpathSync(mkdtempSync(join(tmpdir(), "heel-brew-")));
    const old = cellarGh(prefix, "2.102.0");
    const admin = handler();
    expect(
      admin({
        method: "account.connect",
        params: {
          provider: "cli",
          alias: "gh",
          credential: { type: "static", value: "gh-test-token-not-real" },
          cli: { command: "gh", bin: old, egress: [], credentialEnv: null },
        },
      }),
    ).toMatchObject({ ok: true });
    expect(admin({ method: "account.list" })).toMatchObject({
      ok: true,
      result: [{ alias: "gh", binaryMissing: null }],
    });

    const next = cellarGh(prefix, "2.103.0");
    mkdirSync(join(prefix, "bin"));
    // Homebrew's link to the new version.
    symlinkSync(next, join(prefix, "bin", "gh"));
    rmSync(old);
    expect(admin({ method: "account.list" })).toMatchObject({
      ok: true,
      result: [
        {
          alias: "gh",
          binaryMissing: expect.stringContaining(`heel account set gh --bin ${next}`),
        },
      ],
    });

    expect(admin({ method: "account.bin", params: { alias: "gh", bin: next } })).toMatchObject({
      ok: true,
      result: { alias: "gh", bin: next },
    });
    expect(admin({ method: "account.list" })).toMatchObject({
      ok: true,
      result: [{ alias: "gh", binaryMissing: null }],
    });
  });

  it("refuses --bin on an account that isn't a CLI", () => {
    const admin = handler();
    admin({
      method: "account.connect",
      params: { provider: "mcp", alias: "remote", url: "https://mcp.example.com/mcp" },
    });
    expect(
      admin({ method: "account.bin", params: { alias: "remote", bin: "/usr/bin/true" } }),
    ).toMatchObject({ ok: false, error: { code: "invalid" } });
  });
});
