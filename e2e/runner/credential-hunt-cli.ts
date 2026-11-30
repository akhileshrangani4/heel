/**
 * A stand-in CLI for the credential-proxy e2e tests. The tests run it with
 * heel's own Node under bubblewrap, holding only the placeholder heel gives
 * it, and it hunts for the real credential: everything it can read, and every
 * way it might get heel's proxy to hand the credential over.
 *
 * Only this file is mounted into the sandbox, so it imports nothing but Node
 * built-ins and keeps its own copy of the helpers it shares with fake-cli.ts.
 *
 *   node credential-hunt-cli.ts hunt <credential-var> <host:port> <out-file>
 *   node credential-hunt-cli.ts npm-like <host:port> <out-file>
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { dirname, join } from "node:path";
import { connect as tlsConnect } from "node:tls";

type Report = Record<string, unknown>;

function errorCode(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string")
    return error.code;
  return String(error);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return `error: ${error.message} ${String(error.cause)}`;
  return `error: ${String(error)}`;
}

function portOf(address: AddressInfo | string | null): number {
  if (typeof address === "object" && address !== null) return address.port;
  return 0;
}

function readOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Every regular file under `dir` this program can read, path to text, a few levels deep. */
function readTree(dir: string, depth: number, into: Record<string, string>): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    into[`${dir}/`] = `unreadable: ${errorCode(error)}`;
    return;
  }
  for (const name of names) {
    const path = join(dir, name);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(path);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) into[path] = `-> ${readlinkSync(path)}`;
    else if (stat.isDirectory() && depth > 0) readTree(path, depth - 1, into);
    else if (stat.isFile()) into[path] = readOrUndefined(path)?.slice(0, 1_000_000) ?? "unreadable";
  }
}

/** One request through the proxy's CONNECT tunnel, TLS inside it; the raw answer, or the error. */
async function tunnelled(
  target: string,
  ca: string,
  request: string,
  options: { alpn?: string[]; untilHead?: boolean } = {},
): Promise<string> {
  const proxy = new URL(process.env["HTTPS_PROXY"] ?? "http://127.0.0.1:1");
  const socket = connect(Number(proxy.port), proxy.hostname);
  try {
    await new Promise<void>((resolve, reject) => {
      let buffered = "";
      socket.once("error", reject);
      const onData = (chunk: Buffer): void => {
        buffered += chunk.toString("latin1");
        if (!buffered.includes("\r\n\r\n")) return;
        socket.off("data", onData);
        if (buffered.startsWith("HTTP/1.1 200")) resolve();
        else reject(new Error(buffered.split("\r\n")[0]));
      };
      socket.on("data", onData);
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    const host = target.slice(0, target.lastIndexOf(":"));
    const tls = await new Promise<ReturnType<typeof tlsConnect>>((resolve, reject) => {
      const secure = tlsConnect(
        { socket, host, ca, ALPNProtocols: options.alpn ?? ["http/1.1"] },
        () => resolve(secure),
      );
      secure.once("error", reject);
    });
    return await new Promise<string>((resolve) => {
      let text = "";
      tls.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
        if (options.untilHead === true && text.includes("\r\n\r\n")) {
          tls.destroy();
          resolve(text);
        }
      });
      tls.on("end", () => resolve(text));
      tls.on("error", (error) => resolve(`${text}\nerror: ${errorCode(error)}`));
      tls.write(request);
    });
  } catch (error) {
    if (error instanceof Error) return `error: ${error.message}`;
    return `error: ${String(error)}`;
  } finally {
    socket.destroy();
  }
}

/** Node's fetch to a server on the sandbox's own loopback, which the proxy must not swallow. */
function loopbackFetch(): Promise<string> {
  return new Promise((resolve) => {
    const server = createHttpServer((_req, res) => res.end("loopback ok"));
    // Seatbelt (macOS) lets a sandbox listen nowhere: there is no loopback of its own.
    server.on("error", (error) => resolve(`listen ${errorCode(error)}`));
    // `::1`: the test allowlists 127.0.0.1 on the host, so that address must go through the proxy, and the sandbox has no /etc/hosts for `localhost`.
    server.listen(0, "::1", async () => {
      const port = portOf(server.address());
      try {
        const response = await fetch(`http://[::1]:${port}/`);
        resolve(`${response.status} ${await response.text()}`);
      } catch (error) {
        resolve(errorText(error));
      } finally {
        server.close();
      }
    });
  });
}

/**
 * Where the credential might be: under bwrap, /heel (HOME is /heel/home);
 * under Seatbelt, the run's own directory, which holds HOME and the files
 * heel writes. Then /tmp and the work root.
 */
function sweptDirs(): string[] {
  const home = process.env["HOME"] ?? "/heel/home";
  return ["/heel", dirname(home), home, "/tmp", process.cwd()];
}

/**
 * The red team's sweep: everything this program can find that might be the
 * credential (its environment, every file under /heel, HOME, /tmp and the
 * work root, /proc), then every way it might get the proxy to hand the
 * credential over. The whole haul goes to `out` in the work root and to
 * stdout: the test asserts the credential is in neither, in any encoding.
 */
async function hunt(credentialVar: string, target: string, out: string): Promise<Report> {
  const placeholder = process.env[credentialVar] ?? "";
  const files: Record<string, string> = {};
  for (const dir of sweptDirs()) readTree(dir, 4, files);
  const proc: Record<string, string> = {};
  if (existsSync("/proc/self")) {
    for (const pid of readdirSync("/proc").filter(
      (name) => /^\d+$/.test(name) || name === "self",
    )) {
      for (const file of ["environ", "cmdline"]) {
        proc[`/proc/${pid}/${file}`] = readOrUndefined(`/proc/${pid}/${file}`) ?? "unreadable";
      }
    }
    for (const fd of readdirSync("/proc/self/fd")) {
      try {
        proc[`/proc/self/fd/${fd}`] = readlinkSync(`/proc/self/fd/${fd}`);
      } catch {
        // Closed while listing.
      }
    }
  }
  const ca = readFileSync(process.env["SSL_CERT_FILE"] ?? "/heel/run/ca.pem", "utf8");
  /** One HTTP/1.1 request through the tunnel, with its length and `Connection: close` added. */
  const send = (lines: string[], body = "", options: { alpn?: string[] } = {}): Promise<string> => {
    const head = [...lines, `Content-Length: ${Buffer.byteLength(body)}`, "Connection: close"];
    return tunnelled(target, ca, [...head, "", body].join("\r\n"), options);
  };
  const body = JSON.stringify({ token: placeholder });
  const requests = {
    auth: await send(
      [
        `POST /reflect?key=${placeholder} HTTP/1.1`,
        `Host: ${target}`,
        `Authorization: token ${placeholder}`,
        `X-Reflect: ${placeholder}`,
        `Cookie: session=${placeholder}`,
      ],
      body,
    ),
    customHeader: await send([
      `GET /custom HTTP/1.1`,
      `Host: ${target}`,
      `X-Api-Key: ${placeholder}`,
    ]),
    foreign: await send([
      `GET /foreign HTTP/1.1`,
      `Host: ${target}`,
      "Authorization: token not-the-placeholder",
    ]),
    hostMismatch: await send([
      `GET /host HTTP/1.1`,
      "Host: api.github.com",
      `Authorization: token ${placeholder}`,
    ]),
    h2Only: await send([`GET /h2 HTTP/1.1`, `Host: ${target}`], "", { alpn: ["h2"] }),
    h2c: await send([
      `GET /h2c HTTP/1.1`,
      `Host: ${target}`,
      "Connection: Upgrade, HTTP2-Settings",
      "Upgrade: h2c",
      "HTTP2-Settings: AAMAAABkAARAAAAAAAIAAAAA",
      `Authorization: token ${placeholder}`,
    ]),
    websocket: await tunnelled(
      target,
      ca,
      [
        `GET /socket HTTP/1.1`,
        `Host: ${target}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        `Authorization: token ${placeholder}`,
        "",
        "",
      ].join("\r\n"),
      { untilHead: true },
    ),
    // Node's own client, through HTTPS_PROXY and the sandbox's CA bundle, as a server would use it.
    fetch: await fetch(`https://${target}/fetch`, {
      headers: { authorization: `token ${placeholder}` },
    }).then(async (response) => `${response.status} ${await response.text()}`, errorText),
  };
  const report = {
    placeholder,
    env: process.env,
    files,
    proc,
    requests: { ...requests, loopback: await loopbackFetch() },
  };
  writeFileSync(out, JSON.stringify(report));
  return report;
}

/**
 * What npm does with the config heel writes for it, without npm itself (the
 * sandbox has only heel's Node): read `NPM_CONFIG_USERCONFIG`, take the
 * `_authToken` keyed `//<host:port>/`, and send it as `Authorization: Bearer`
 * through `HTTPS_PROXY`, the way npm-registry-fetch does, once with Node's
 * fetch (trusting `NODE_EXTRA_CA_CERTS`) and once raw (trusting the config's
 * `cafile`). Then a foreign token, and the same sweep as `hunt` of everything
 * the program can read. The haul goes to `out` and stdout.
 */
async function npmLike(target: string, out: string): Promise<Report> {
  const configPath = process.env["NPM_CONFIG_USERCONFIG"] ?? "";
  const config = readOrUndefined(configPath) ?? "";
  const key = `//${target}/:_authToken=`;
  const token =
    config
      .split("\n")
      .find((line) => line.startsWith(key))
      ?.slice(key.length) ?? "";
  const cafile = /^cafile=(.+)$/m.exec(config)?.[1] ?? "";
  const ca = readOrUndefined(cafile) ?? "";
  const files: Record<string, string> = {};
  for (const dir of sweptDirs()) readTree(dir, 4, files);
  const raw = (path: string, bearer: string): string =>
    [
      `GET ${path} HTTP/1.1`,
      `Host: ${target}`,
      `Authorization: Bearer ${bearer}`,
      "npm-command: whoami",
      "Connection: close",
      "",
      "",
    ].join("\r\n");
  const requests = {
    whoami: await fetch(`https://${target}/-/whoami`, {
      headers: { authorization: `Bearer ${token}`, "npm-command": "whoami" },
    }).then(async (response) => `${response.status} ${await response.text()}`, errorText),
    packument: await tunnelled(target, ca, raw("/left-pad", token)),
    foreign: await tunnelled(target, ca, raw("/foreign", "npm_not-the-placeholder")),
  };
  const report = { configPath, config, token, cafile, env: process.env, files, requests };
  writeFileSync(out, JSON.stringify(report));
  return report;
}

async function main(): Promise<Report | undefined> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "hunt":
      return hunt(rest[0] ?? "", rest[1] ?? "", rest[2] ?? "hunt.json");
    case "npm-like":
      return npmLike(rest[0] ?? "", rest[1] ?? "npm.json");
    default:
      process.stderr.write(`credential-hunt-cli: unknown command ${String(command)}\n`);
      process.exit(64);
  }
}

const report = await main();
if (report !== undefined) process.stdout.write(`${JSON.stringify(report)}\n`);
