/**
 * The handshake on a Windows admin pipe (ADR 0015). Anyone can make a pipe
 * of heel's name while heel is stopped, so before a command goes over it,
 * each side proves it can read the key in heel's home, which only
 * Administrators, SYSTEM and heel's account can open:
 *
 *   client → 32-byte challenge C
 *   heel   → HMAC(key, "heel-server" ‖ C), then its own 32-byte challenge S
 *   client → HMAC(key, "heel-client" ‖ S), then the request line
 *
 * The labels stop either side from passing the other's answer back.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { hasErrnoCode } from "../util/errno.ts";

const SIZE = 32;
const SERVER_LABEL = "heel-server";
const CLIENT_LABEL = "heel-client";

/** Whether `path` names a Windows named pipe rather than a file. */
export function isPipePath(path: string): boolean {
  return /^\\\\[.?]\\pipe\\/i.test(path);
}

function answer(key: Buffer, label: string, challenge: Buffer): Buffer {
  return createHmac("sha256", key).update(label).update(challenge).digest();
}

function matches(expected: Buffer, got: Buffer): boolean {
  return got.length === expected.length && timingSafeEqual(expected, got);
}

/** The key, made the first time heel serves; it takes its folder's ACL. Throws if unreadable. */
export function loadOrCreatePipeKey(keyFile: string): Buffer {
  try {
    writeFileSync(keyFile, randomBytes(SIZE), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!hasErrnoCode(error, "EEXIST")) throw error;
  }
  return readPipeKey(keyFile);
}

/** Throws ENOENT, EACCES or EPERM as `readFileSync` does; a short key is refused. */
export function readPipeKey(keyFile: string): Buffer {
  const key = readFileSync(keyFile);
  if (key.length < SIZE) throw new Error(`${keyFile} is shorter than ${SIZE} bytes`);
  return key;
}

/** Exactly `size` bytes from a paused socket, or null if it ends first. Leaves the rest unread. */
export function readExactly(socket: Socket, size: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const cleanup = (): void => {
      socket.off("readable", attempt);
      socket.off("end", fail);
      socket.off("close", fail);
    };
    function attempt(): void {
      const chunk = socket.read(size) as Buffer | null;
      if (chunk === null) return;
      cleanup();
      if (chunk.length === size) resolve(chunk);
      else resolve(null);
    }
    function fail(): void {
      cleanup();
      resolve(null);
    }
    socket.on("readable", attempt);
    socket.once("end", fail);
    socket.once("close", fail);
    attempt();
  });
}

/** heel's half: true once the client has proved it holds the key. */
export async function serverHandshake(socket: Socket, key: Buffer): Promise<boolean> {
  const challenge = await readExactly(socket, SIZE);
  if (challenge === null) return false;
  const own = randomBytes(SIZE);
  socket.write(Buffer.concat([answer(key, SERVER_LABEL, challenge), own]));
  const reply = await readExactly(socket, SIZE);
  if (reply === null) return false;
  return matches(answer(key, CLIENT_LABEL, own), reply);
}

/** The client's half: true once heel has proved it holds the key; the client's answer is then sent. */
export async function clientHandshake(socket: Socket, key: Buffer): Promise<boolean> {
  const own = randomBytes(SIZE);
  socket.write(own);
  const reply = await readExactly(socket, SIZE * 2);
  if (reply === null) return false;
  if (!matches(answer(key, SERVER_LABEL, own), reply.subarray(0, SIZE))) return false;
  socket.write(answer(key, CLIENT_LABEL, reply.subarray(SIZE)));
  return true;
}
