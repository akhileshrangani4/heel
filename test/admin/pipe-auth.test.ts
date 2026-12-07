import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { AdminClientError, adminCall } from "../../src/admin/client.ts";
import { isPipePath } from "../../src/admin/pipe-auth.ts";
import type { AdminRequest } from "../../src/admin/protocol.ts";
import { AdminSocketError, startAdminServer } from "../../src/admin/server.ts";
import { resolveConfig, windowsPipeFor } from "../../src/config/resolve.ts";
import { HeelConfigFileSchema } from "../../src/config/schema.ts";
import { tempDir, testStore } from "../helpers/store.ts";
import { handlerFor, silent } from "./admin-socket.ts";

/** A real named pipe on Windows (as heel uses there), a Unix socket elsewhere: the same handshake. */
function endpoint(dir: string, name: string): string {
  if (process.platform === "win32")
    return `\\\\.\\pipe\\heel-test-${randomBytes(8).toString("hex")}-${name}`;
  return join(dir, `${name}.sock`);
}

/** A keyed admin server, as heel serves on Windows. */
async function keyed() {
  const dir = tempDir("heel-pipe-");
  const path = endpoint(dir, "admin");
  const keyFile = join(dir, "admin-pipe.key");
  const t = testStore();
  const heard: AdminRequest[] = [];
  const handle = handlerFor(t);
  const server = await startAdminServer({
    path,
    keyFile,
    handle: (request) => {
      heard.push(request);
      return handle(request);
    },
    log: silent,
  });
  onTestFinished(() => server.close());
  return { dir, path, keyFile, heard };
}

/** A program that took heel's name: it never knew the key, and keeps what it's sent. */
async function squatter(
  dir: string,
  path = endpoint(dir, "squat"),
): Promise<{ path: string; received: () => Buffer }> {
  const chunks: Buffer[] = [];
  const server = createServer((socket: Socket) => {
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      if (chunks.length === 1) socket.write(randomBytes(64));
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { path, received: () => Buffer.concat(chunks) };
}

describe("admin pipe handshake", () => {
  it("I-86: a client holding the key gets its answer", async () => {
    const { path, keyFile, heard } = await keyed();
    const reply = await adminCall({ path, keyFile }, { method: "ping" });
    expect(reply.ok).toBe(true);
    expect(heard.map((r) => r.method)).toEqual(["ping"]);
  });

  it("I-86: heel makes its key on first start, and keeps it after", async () => {
    const { keyFile } = await keyed();
    expect(existsSync(keyFile)).toBe(true);
    expect(readFileSync(keyFile).length).toBe(32);
  });

  it("I-86: a client sends nothing to an end that can't prove it holds the key", async () => {
    const { dir, keyFile } = await keyed();
    const squat = await squatter(dir);
    const call = adminCall({ path: squat.path, keyFile }, {
      method: "connect.secret",
      params: { secret: "hunter2" },
    } as unknown as AdminRequest);
    await expect(call).rejects.toThrow(/couldn't prove it is heel, so nothing was sent/);
    // Only the 32-byte challenge reached it: no request, no secret.
    expect(squat.received().length).toBe(32);
    expect(squat.received().toString("latin1")).not.toContain("hunter2");
  });

  it("I-86: a client with another key is refused, and heel hears nothing", async () => {
    const { dir, path, heard } = await keyed();
    const wrong = join(dir, "wrong.key");
    writeFileSync(wrong, randomBytes(32));
    await expect(adminCall({ path, keyFile: wrong }, { method: "ping" })).rejects.toBeInstanceOf(
      AdminClientError,
    );
    expect(heard).toEqual([]);
  });

  it("I-86: a client that skips the handshake gets nothing done", async () => {
    const { path, heard } = await keyed();
    await expect(adminCall(path, { method: "ping" }, 1_000)).rejects.toBeInstanceOf(
      AdminClientError,
    );
    expect(heard).toEqual([]);
  });

  it("I-86: heel won't start when its name is already taken", async () => {
    const dir = tempDir("heel-pipe-");
    const squat = await squatter(dir);
    const start = startAdminServer({
      path: squat.path,
      keyFile: join(dir, "admin-pipe.key"),
      handle: handlerFor(testStore()),
      log: silent,
    });
    await expect(start).rejects.toBeInstanceOf(AdminSocketError);
  });

  it("says to start heel when the key isn't there yet", async () => {
    const dir = tempDir("heel-pipe-");
    const call = adminCall(
      { path: endpoint(dir, "admin"), keyFile: join(dir, "admin-pipe.key") },
      { method: "ping" },
    );
    await expect(call).rejects.toMatchObject({ failure: "not_running" });
  });

  it("refuses a pipe with no key file", async () => {
    const t = testStore();
    const start = startAdminServer({
      path: "\\\\.\\pipe\\heel-test",
      keyFile: null,
      handle: handlerFor(t),
      log: silent,
    });
    await expect(start).rejects.toBeInstanceOf(AdminSocketError);
  });
});

describe("the admin address on each system", () => {
  const file = HeelConfigFileSchema.parse({});

  it("Windows: a pipe named for heel's home, and a key file in it", () => {
    const config = resolveConfig(file, "C:\\ProgramData\\heel", null, "win32");
    expect(isPipePath(config.adminSocketPath)).toBe(true);
    expect(config.adminSocketPath).toBe(windowsPipeFor("C:\\ProgramData\\heel"));
    expect(config.adminSocketPath).toMatch(/^\\\\\.\\pipe\\heel-[0-9a-f]{16}$/);
    expect(config.adminKeyFile).not.toBeNull();
    expect(windowsPipeFor("C:\\Users\\a\\.heel")).not.toBe(windowsPipeFor("C:\\ProgramData\\heel"));
  });

  it("macOS and Linux: a socket file and no key", () => {
    const config = resolveConfig(file, "/var/heel", null, "darwin");
    // The host's own path rules resolve it, so on a Windows test host it gets a drive letter.
    expect(config.adminSocketPath).toBe(resolve("/var/heel", "admin.sock"));
    expect(config.adminKeyFile).toBeNull();
  });
});
