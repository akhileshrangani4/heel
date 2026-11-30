import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { newPlaceholder } from "../../src/runner/credential-auth.ts";
import { REDACTED } from "../../src/runner/scrub.ts";
import type { SandboxSpec } from "../../src/runner/spec.ts";
import { startUnsandboxed, unsandboxedEnv } from "../../src/runner/unsandboxed.ts";

const TOKEN = "outside-token-not-real-0123456789";

function workRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "heel-outside-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** Node, printing what the script writes; the script reads the program's own environment. */
function node(script: string, extra: Partial<SandboxSpec> = {}): SandboxSpec {
  const root = workRoot();
  return { binary: process.execPath, args: ["-e", script], workRoot: root, cwd: root, ...extra };
}

async function ran(spec: SandboxSpec) {
  const program = await startUnsandboxed(spec);
  const [stdout, stderr, outcome] = await Promise.all([
    text(program.stdout),
    text(program.stderr),
    program.done,
  ]);
  return { stdout, stderr, outcome };
}

async function text(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

describe("a program run outside the sandbox (--no-sandbox, ADR 0011)", () => {
  it("gets an environment heel builds, with nothing of heel's own, in its directory", async () => {
    process.env["HEEL_TEST_OUTSIDE"] = "heel's own";
    onTestFinished(() => {
      delete process.env["HEEL_TEST_OUTSIDE"];
    });
    const spec = node(
      "process.stdout.write(JSON.stringify({ env: process.env, cwd: process.cwd() }))",
      {
        env: { GH_PROMPT_DISABLED: "1" },
      },
    );
    const { stdout, outcome } = await ran(spec);
    expect(outcome).toEqual({ kind: "exited", code: 0 });
    const seen = JSON.parse(stdout) as { env: Record<string, string>; cwd: string };
    expect(seen.cwd).toBe(spec.cwd);
    expect(seen.env["HEEL_TEST_OUTSIDE"]).toBeUndefined();
    expect(seen.env["GH_PROMPT_DISABLED"]).toBe("1");
    expect(seen.env["PATH"]?.split(":")[0]).toBe(dirname(process.execPath));
    // A private HOME and TMPDIR of its own, not heel's.
    expect(seen.env["HOME"]).toMatch(/heel-run-[^/]+\/home$/);
    expect(seen.env["TMPDIR"]).toMatch(/heel-run-[^/]+\/tmp$/);
  });

  it("gets the credential where its placeholder was, and the output never shows it", async () => {
    const placeholder = newPlaceholder();
    const spec = node("process.stdout.write(process.env.NOTES_TOKEN)", {
      env: { NOTES_TOKEN: placeholder },
      network: {
        kind: "egress",
        allow: ["api.notes.example"],
        inject: {
          hosts: ["api.notes.example"],
          auth: { type: "authorization", schemes: ["bearer"] },
          placeholder,
          credential: async () => TOKEN,
        },
      },
    });
    const env = unsandboxedEnv(spec, { placeholder, value: TOKEN }, { home: "/h", tmp: "/t" });
    expect(env["NOTES_TOKEN"]).toBe(TOKEN);
    const { stdout } = await ran(spec);
    expect(stdout).toBe(REDACTED.toString("utf8"));
  });

  it("is stopped at its wall-time limit", async () => {
    const { outcome } = await ran(
      node("setTimeout(() => {}, 60_000)", { limits: { wallTimeMs: 200 } }),
    );
    expect(outcome).toEqual({ kind: "limit", limit: "time" });
  });

  it("refuses files, which only the sandbox has a place for, before anything runs", async () => {
    await expect(
      startUnsandboxed(node("0", { files: [{ name: "npmrc", content: "x" }] })),
    ).rejects.toThrow("files for the program need the sandbox");
  });

  it("refuses a binary inside the writable work root, as the sandbox does (I-34)", async () => {
    const root = workRoot();
    await expect(
      startUnsandboxed({ binary: join(root, "gh"), args: [], workRoot: root, cwd: root }),
    ).rejects.toThrow("inside the writable work root");
  });
});
