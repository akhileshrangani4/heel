import { execFile, spawnSync } from "node:child_process";
import { chmodSync, lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { AdminClientError } from "../../src/admin/client.ts";
import { ADMIN_SOCKET_MODE, AdminSocketError, startAdminServer } from "../../src/admin/server.ts";
import { tempDir, testStore } from "../helpers/store.ts";
import { call, handlerFor, resultOf, serve, silent } from "./admin-socket.ts";

/** Absolute path to python3, so it still resolves under sudo's secure_path. */
function python3(): string | null {
  const found = spawnSync("sh", ["-c", "command -v python3"], { encoding: "utf8" });
  const path = found.stdout.trim();
  if (found.status === 0 && path) return path;
  return null;
}

const PYTHON = python3();

/** Leaves a socket file that nobody listens on, as a crashed heel would. */
function leaveStaleSocket(path: string): void {
  if (!PYTHON) throw new Error("python3 is needed to create a stale socket");
  const made = spawnSync(PYTHON, [
    "-c",
    "import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])",
    path,
  ]);
  if (made.status !== 0) throw new Error(`could not create a stale socket: ${made.stderr}`);
}

/**
 * Can this host run a command as `nobody`? Locally without sudo the test is
 * skipped; CI sets HEEL_REQUIRE_PRIVILEGED_TESTS so a skip there is a failure.
 */
const canRunAsNobody =
  PYTHON !== null && spawnSync("sudo", ["-n", "-u", "nobody", "true"]).status === 0;
const mustRunAsNobody = process.env["HEEL_REQUIRE_PRIVILEGED_TESTS"] === "1";

/** Connects to `path` as the `nobody` user; resolves with the outcome python reports. */
function connectAsNobody(path: string): Promise<{ connected: boolean; error: string }> {
  const script = [
    "import socket,sys",
    "s=socket.socket(socket.AF_UNIX)",
    "try:",
    "    s.connect(sys.argv[1]); print('connected')",
    "except OSError as e:",
    "    print(type(e).__name__)",
  ].join("\n");
  return new Promise((resolve, reject) => {
    execFile(
      "sudo",
      ["-n", "-u", "nobody", PYTHON ?? "python3", "-c", script, path],
      { encoding: "utf8", timeout: 10_000 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        const outcome = stdout.trim();
        resolve({ connected: outcome === "connected", error: outcome });
      },
    );
  });
}

describe("admin socket permissions", () => {
  it("binds the socket with mode 0600, owned by the heel user", async () => {
    const { path } = await serve();
    const stat = lstatSync(path);
    expect(stat.isSocket()).toBe(true);
    expect(stat.mode & 0o777).toBe(ADMIN_SOCKET_MODE);
    expect(stat.uid).toBe(process.getuid?.());
  });

  it.skipIf(!canRunAsNobody && !mustRunAsNobody)(
    "refuses a connection from another Unix user",
    async () => {
      const dir = tempDir("heel-sock-");
      // Let other users reach the directory, so only the socket's own mode
      // stands between them and heel.
      chmodSync(dir, 0o755);
      const { path } = await serve({ dir });

      const refused = await connectAsNobody(path);
      expect(refused).toEqual({ connected: false, error: "PermissionError" });

      // Control: the same user does connect once the socket is opened up, so
      // the refusal above came from the 0600 mode and nothing else.
      chmodSync(path, 0o666);
      expect(await connectAsNobody(path)).toMatchObject({ connected: true });
    },
  );

  it("creates a missing socket directory with mode 0700", async () => {
    const dir = join(tempDir("heel-sock-"), "run", "heel");
    await serve({ dir });
    expect(lstatSync(dir).mode & 0o777).toBe(0o700);
  });

  it("refuses a socket directory that other users can write to", async () => {
    const dir = tempDir("heel-sock-");
    chmodSync(dir, 0o777);
    await expect(serve({ dir })).rejects.toThrow(AdminSocketError);
  });

  it("refuses to take over a socket another heel is listening on", async () => {
    const { t, path } = await serve();
    await expect(startAdminServer({ path, handle: handlerFor(t), log: silent })).rejects.toThrow(
      /already listening/,
    );
    // The live server is untouched.
    expect(resultOf(await call(path, { method: "ping" }))).toMatchObject({ version: "test" });
  });

  it.skipIf(PYTHON === null)("replaces a stale socket left by a crash", async () => {
    const t = testStore();
    const path = join(tempDir("heel-sock-"), "admin.sock");
    leaveStaleSocket(path);
    const server = await startAdminServer({ path, handle: handlerFor(t), log: silent });
    onTestFinished(() => server.close());
    expect(lstatSync(path).mode & 0o777).toBe(ADMIN_SOCKET_MODE);
    expect(resultOf(await call(path, { method: "ping" }))).toMatchObject({ version: "test" });
  });

  it("never deletes a file at the socket path that is not a socket", async () => {
    const t = testStore();
    const path = join(tempDir("heel-sock-"), "admin.sock");
    writeFileSync(path, "keep me");
    await expect(startAdminServer({ path, handle: handlerFor(t), log: silent })).rejects.toThrow(
      /not a socket/,
    );
    expect(lstatSync(path).isFile()).toBe(true);
  });

  it("reports a missing server as not running", async () => {
    const path = join(tempDir("heel-sock-"), "admin.sock");
    const error = await call(path, { method: "ping" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdminClientError);
    expect((error as AdminClientError).failure).toBe("not_running");
  });
});
