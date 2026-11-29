import { describe, expect, it } from "vitest";
import {
  type HelperExit,
  helperStoppedError,
  startupReason,
} from "../../src/codemode/helper-process.ts";
import { CodemodeHost, HostedCodeWorker } from "../../src/codemode/hosted.ts";
import { runScript } from "../../src/codemode/run.ts";
import { AGENT, INSTALL_DIR, pipeline } from "./hosted-setup.ts";

const LIMITS = {
  maxCalls: 200,
  maxSeconds: 10,
  maxMemory: 256 * 1024 * 1024,
  maxStdout: 1_000_000,
};

/** A helper that is a few lines of Node instead of heel's, with no sandbox around it. */
class FakeHelper extends CodemodeHost {
  readonly #program: string;
  constructor(program: string, exits: HelperExit[]) {
    super({ installDir: INSTALL_DIR, seatbelt: false, onExit: (exit) => exits.push(exit) });
    this.#program = program;
  }
  override command(): { file: string; args: string[] } {
    return { file: process.execPath, args: ["-e", this.#program] };
  }
}

describe("the code-mode helper", () => {
  it("fails a script whose worker can't start, instead of leaving it waiting", async () => {
    // A helper that may not start worker threads can't make a worker for any script.
    class NoWorkers extends CodemodeHost {
      override args(): string[] {
        return super.args().filter((a) => a !== "--allow-worker");
      }
    }
    const broken = new NoWorkers({ installDir: INSTALL_DIR });
    try {
      const result = await runScript({
        code: `print("never")`,
        agent: AGENT,
        modules: [],
        pipeline: pipeline(),
        worker: new HostedCodeWorker(broken),
        limits: {},
      });
      expect(result.status).toBe("error");
      expect(result.stdout).toBe("");
    } finally {
      await broken.close();
    }
  }, 20_000);

  it("tells the script why a helper that couldn't start stopped, from its stderr", async () => {
    // Node's own words when the sandbox keeps it from its OpenSSL config.
    const stderr =
      "/opt/homebrew/bin/node: OpenSSL configuration error:\n" +
      "80:error:80000001:system library:BIO_new_file:Operation not permitted:crypto/bio/bss_file.c:73:calling fopen(/opt/homebrew/etc/openssl@4/openssl.cnf, rb)\n\n";
    const exits: HelperExit[] = [];
    const dead = new FakeHelper(
      `process.stderr.write(${JSON.stringify(stderr)}, () => process.exit(1));`,
      exits,
    );
    try {
      const step = await new HostedCodeWorker(dead).start("1 + 1", [], LIMITS, () => {});
      expect(step).toEqual({
        kind: "failed",
        error:
          "the code-mode helper couldn't start: /opt/homebrew/bin/node: OpenSSL configuration error: " +
          "80:error:80000001:system library:BIO_new_file:Operation not permitted:crypto/bio/bss_file.c:73:" +
          "calling fopen(/opt/homebrew/etc/openssl@4/openssl.cnf, rb) (more in heel's log: heel logs)",
      });
      expect(exits[0]?.detail).toContain("OpenSSL configuration error");
    } finally {
      await dead.close();
    }
  }, 20_000);

  it("keeps what a helper wrote to stderr after it answered out of the script's error, in the log only", async () => {
    const exits: HelperExit[] = [];
    // Answers the script once, then writes something private to stderr and dies.
    const answered = new FakeHelper(
      `process.stdin.once("data", (line) => {
        const id = JSON.parse(String(line).split("\\n")[0]).id;
        process.stdout.write(JSON.stringify({ id, type: "stdout", text: "hi" }) + "\\n", () =>
          process.stderr.write("password=hunter2\\n", () => process.exit(1)));
      });`,
      exits,
    );
    try {
      let printed = "";
      const step = await new HostedCodeWorker(answered).start("1 + 1", [], LIMITS, (text) => {
        printed += text;
      });
      expect(printed).toBe("hi");
      expect(step).toEqual({
        kind: "failed",
        error: "the code-mode helper stopped; heel's log says why (heel logs)",
      });
      expect(JSON.stringify(step)).not.toContain("hunter2");
      expect(exits[0]?.detail).toContain("password=hunter2");
    } finally {
      await answered.close();
    }
  }, 20_000);
});

describe("why a helper stopped, as the script hears it", () => {
  it("is the line Node wrote, with the line after it when the first ends in a colon", () => {
    expect(startupReason("node: bad option: --nope\n")).toBe("node: bad option: --nope");
    expect(
      startupReason("\n  node: OpenSSL configuration error:\n  80:error:fopen(/x, rb)\n\n"),
    ).toBe("node: OpenSSL configuration error: 80:error:fopen(/x, rb)");
    expect(startupReason("spawn /usr/bin/sandbox-exec ENOENT")).toBe(
      "spawn /usr/bin/sandbox-exec ENOENT",
    );
  });

  it("is cut short, and nothing when the helper wrote nothing", () => {
    const long = startupReason(`node: ${"x".repeat(1000)}\nsecond line`);
    expect(long?.length).toBe(300);
    expect(long?.endsWith("…")).toBe(true);
    expect(startupReason("")).toBeNull();
    expect(startupReason("\n \n")).toBeNull();
  });

  it("carries stderr only from a helper that never answered; after that, it points to the log", () => {
    expect(helperStoppedError(false, "node: bad option: --nope")).toBe(
      "the code-mode helper couldn't start: node: bad option: --nope (more in heel's log: heel logs)",
    );
    expect(helperStoppedError(true, "token=abc123")).toBe(
      "the code-mode helper stopped; heel's log says why (heel logs)",
    );
    expect(helperStoppedError(false, "")).toBe(
      "the code-mode helper stopped; heel's log says why (heel logs)",
    );
  });
});
