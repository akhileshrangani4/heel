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
import { binaryState, cellarSuccessor } from "../../src/definitions/cli/binary.ts";
import { setCliBinary } from "../../src/vault/cli-binary.ts";
import { cliPipeline } from "../helpers/cli-pipeline.ts";
import { ALLOW_GH } from "./run-route-helpers.ts";

/** `brew upgrade gh` removing the binary a CLI account names: refused, with the fix. */

/** A Homebrew-like prefix in a temporary directory, with gh at `version` and its links. */
function brewPrefix(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "heel-brew-")));
}

function install(prefix: string, version: string): string {
  const bin = join(prefix, "Cellar", "gh", version, "bin", "gh");
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(bin, "#!/bin/sh\n");
  chmodSync(bin, 0o755);
  for (const link of [join(prefix, "bin", "gh"), join(prefix, "opt", "gh")]) {
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { force: true });
  }
  symlinkSync(bin, join(prefix, "bin", "gh"));
  symlinkSync(join(prefix, "Cellar", "gh", version), join(prefix, "opt", "gh"));
  return bin;
}

/** gh connected at `bin`, with the filesystem deciding whether it's still there. */
function ghAt(bin: string) {
  return cliPipeline({
    owner: ALLOW_GH,
    binaryState,
    settings: {
      transport: "cli",
      command: "gh",
      bin,
      egress: ["api.github.com", "github.com"],
      credentialEnv: null,
    },
  });
}

const LIST = ["gh", "pr", "list", "-R", "acme/web"];

describe("a CLI account whose binary moved", () => {
  it("I-34: refuses a command when the binary is gone, naming the account, the path and the fix", async () => {
    const prefix = brewPrefix();
    const old = install(prefix, "2.102.0");
    const h = ghAt(old);
    rmSync(old);
    const answer = await h.run({ argv: LIST, cwd: h.repo });
    expect(answer).toMatchObject({ status: 403, body: { reason: "binary_missing" } });
    const message = String(answer.body["message"]);
    expect(message).toContain(`"github"`);
    expect(message).toContain(old);
    expect(message).toContain("Tell your user; retrying won't help.");
    expect(h.started).toEqual([]);
  });

  it("I-34: suggests the newer Cellar version's file after an upgrade, and still runs nothing", async () => {
    const prefix = brewPrefix();
    const old = install(prefix, "2.102.0");
    const h = ghAt(old);
    const next = install(prefix, "2.103.0");
    rmSync(dirname(dirname(old)), { recursive: true });
    const answer = await h.run({ argv: LIST, cwd: h.repo });
    expect(answer).toMatchObject({ status: 403, body: { reason: "binary_missing" } });
    expect(answer.body["message"]).toContain(`heel account set github --bin ${next}`);
    expect(h.started).toEqual([]);
  });

  it("I-34: suggests no path when no newer version is installed", async () => {
    const prefix = brewPrefix();
    const old = install(prefix, "2.102.0");
    const h = ghAt(old);
    rmSync(join(prefix, "bin", "gh"));
    rmSync(join(prefix, "opt", "gh"));
    rmSync(old);
    const answer = await h.run({ argv: LIST, cwd: h.repo });
    expect(answer).toMatchObject({ status: 403, body: { reason: "binary_missing" } });
    const message = String(answer.body["message"]);
    expect(message).not.toContain("An upgrade moved it");
    expect(message).not.toContain("--bin /");
    expect(message).toContain('heel account set github --bin "$(realpath "$(command -v gh)")"');
  });

  it("I-34: refuses a binary replaced by a link, rather than following it", async () => {
    const prefix = brewPrefix();
    const old = install(prefix, "2.102.0");
    const h = ghAt(old);
    const elsewhere = join(prefix, "elsewhere");
    writeFileSync(elsewhere, "#!/bin/sh\n");
    rmSync(old);
    symlinkSync(elsewhere, old);
    const answer = await h.run({ argv: LIST, cwd: h.repo });
    expect(answer).toMatchObject({ status: 403, body: { reason: "binary_missing" } });
    expect(h.started).toEqual([]);
  });

  it("I-34: doesn't run an allowed command whose binary went away after the decision", async () => {
    let checks = 0;
    const h = cliPipeline({
      owner: ALLOW_GH,
      binaryState: () => {
        checks += 1;
        if (checks === 1) return "ok";
        return "missing";
      },
    });
    const answer = await h.run({ argv: LIST, cwd: h.repo });
    expect(answer).toMatchObject({
      status: 200,
      body: { status: "error", stopped: "binary_missing" },
    });
    expect(h.started).toEqual([]);
  });

  it("I-34: heel account set --bin takes only the file itself, then runs it", async () => {
    const prefix = brewPrefix();
    const old = install(prefix, "2.102.0");
    const h = ghAt(old);
    const next = install(prefix, "2.103.0");
    rmSync(old);
    const set = (bin: string) => setCliBinary(h.t.db, h.t.orgId, "github", bin);
    expect(set(join(prefix, "bin", "gh"))).toMatchObject({
      ok: false,
      message: `--bin must be the binary itself, not a link: use ${next}`,
    });
    expect(set(old)).toMatchObject({ ok: false, code: "invalid_settings" });
    expect(set("gh")).toMatchObject({ ok: false, code: "invalid_settings" });
    expect(set(next)).toMatchObject({ ok: true, account: { alias: "github", bin: next } });
    const answer = await h.run({ argv: LIST, cwd: h.repo });
    expect(answer).toMatchObject({ status: 200, body: { status: "ran" } });
    expect(h.started.map((s) => s.binary)).toEqual([next]);
  });

  it("suggests nothing for a path outside a Cellar, or a link leading out of the formula", () => {
    const prefix = brewPrefix();
    const old = install(prefix, "2.102.0");
    expect(cellarSuccessor("/usr/bin/gh")).toBeNull();
    expect(cellarSuccessor(old)).toBeNull();
    const other = join(prefix, "Cellar", "evil", "1.0", "bin", "gh");
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(other, "#!/bin/sh\n");
    rmSync(join(prefix, "bin", "gh"));
    symlinkSync(other, join(prefix, "bin", "gh"));
    rmSync(join(prefix, "opt", "gh"));
    rmSync(old);
    expect(cellarSuccessor(old)).toBeNull();
  });
});
