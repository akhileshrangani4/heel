import { connect, type Socket } from "node:net";
import { hasErrnoCode } from "../util/errno.ts";
import { clientHandshake, readPipeKey } from "./pipe-auth.ts";
import {
  ADMIN_IDLE_TIMEOUT_MS,
  type AdminMethod,
  type AdminReply,
  type AdminRequestOf,
  AdminResponseSchema,
  encodeAdminLine,
} from "./protocol.ts";

/** Why the CLI could not get an answer from `heel serve`. */
export type AdminClientFailure = "not_running" | "permission_denied" | "timeout" | "bad_response";

export class AdminClientError extends Error {
  override readonly name = "AdminClientError";
  readonly failure: AdminClientFailure;
  constructor(failure: AdminClientFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.failure = failure;
  }
}

/** Pure: a message a person can act on for a connect error. */
export function describeConnectError(path: string, error: unknown): AdminClientError {
  if (hasErrnoCode(error, "ENOENT") || hasErrnoCode(error, "ECONNREFUSED")) {
    return new AdminClientError(
      "not_running",
      `heel isn't running (no socket at ${path}). Start it with: heel start. If it runs elsewhere (another HEEL_HOME, or as another user), set HEEL_HOME here to its folder.`,
      { cause: error },
    );
  }
  if (hasErrnoCode(error, "EACCES") || hasErrnoCode(error, "EPERM")) {
    return new AdminClientError(
      "permission_denied",
      `permission denied on ${path}; run this command as the heel user`,
      { cause: error },
    );
  }
  return new AdminClientError("not_running", `could not reach heel at ${path}`, { cause: error });
}

/** Where heel's admin socket is, and the key a Windows pipe needs (pipe-auth.ts). */
export interface AdminAddress {
  path: string;
  keyFile: string | null;
}

/** The config's admin address, for `adminCall`. */
export function adminAddress(config: {
  adminSocketPath: string;
  adminKeyFile: string | null;
}): AdminAddress {
  return { path: config.adminSocketPath, keyFile: config.adminKeyFile };
}

/** The pipe key, or the failure that stops the call before it connects. */
function keyFor(keyFile: string): Buffer | AdminClientError {
  try {
    return readPipeKey(keyFile);
  } catch (error) {
    if (hasErrnoCode(error, "ENOENT")) {
      return new AdminClientError(
        "not_running",
        `heel isn't running (no ${keyFile}). Start it with: heel start.`,
        { cause: error },
      );
    }
    if (hasErrnoCode(error, "EACCES") || hasErrnoCode(error, "EPERM")) {
      return new AdminClientError(
        "permission_denied",
        `can't read ${keyFile}: run this from a terminal opened with Run as administrator`,
        { cause: error },
      );
    }
    return new AdminClientError("bad_response", `can't read ${keyFile}`, { cause: error });
  }
}

/** Sends the request once heel has proved it holds the key; false when it hasn't. */
async function sendAfterHandshake(
  socket: Socket,
  key: Buffer,
  line: string,
  collect: (chunk: Buffer) => void,
): Promise<boolean> {
  const proved = await clientHandshake(socket, key);
  if (!proved) return false;
  socket.on("data", collect);
  socket.write(line);
  return true;
}

export function adminCall<M extends AdminMethod>(
  address: string | AdminAddress,
  request: AdminRequestOf<M>,
  timeoutMs: number = ADMIN_IDLE_TIMEOUT_MS,
): Promise<AdminReply<M>> {
  let path: string;
  let keyFile: string | null = null;
  if (typeof address === "string") path = address;
  else ({ path, keyFile } = address);
  let key: Buffer | null = null;
  if (keyFile !== null) {
    const read = keyFor(keyFile);
    if (read instanceof AdminClientError) return Promise.reject(read);
    key = read;
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      outcome();
    };
    const line = encodeAdminLine(request);
    const chunks: Buffer[] = [];
    const socket = connect(path, () => {
      if (key === null) {
        socket.write(line);
        return;
      }
      sendAfterHandshake(socket, key, line, collect).then((sent) => {
        if (sent) return;
        settle(() =>
          reject(
            new AdminClientError(
              "bad_response",
              `whatever answered on ${path} couldn't prove it is heel, so nothing was sent to it. Another program may hold heel's pipe name: stop it, then heel start.`,
            ),
          ),
        );
      });
    });
    socket.setTimeout(timeoutMs, () =>
      settle(() =>
        reject(new AdminClientError("timeout", `heel did not answer within ${timeoutMs} ms`)),
      ),
    );
    const collect = (chunk: Buffer): void => {
      chunks.push(chunk);
    };
    // With a key, the handshake reads first, and the reply is collected once it passes.
    if (key === null) socket.on("data", collect);
    socket.on("error", (error) => settle(() => reject(describeConnectError(path, error))));
    socket.on("end", () =>
      settle(() => {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch (error) {
          reject(
            new AdminClientError("bad_response", "heel sent a response that is not JSON", {
              cause: error,
            }),
          );
          return;
        }
        const parsed = AdminResponseSchema.safeParse(json);
        // The result is what this method's handler returned; callers allow for an older heel.
        if (parsed.success) resolve(parsed.data as AdminReply<M>);
        else reject(new AdminClientError("bad_response", "heel sent a malformed response"));
      }),
    );
  });
}
