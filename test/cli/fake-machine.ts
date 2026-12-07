import { createHash } from "node:crypto";
import { CLOUDFLARED_RELEASE } from "../../src/cli/install/cloudflared.ts";
import type { FileStat, InstallSystem, RunResult } from "../../src/cli/install/system.ts";
import { REGISTRY_LATEST } from "../../src/cli/update.ts";
import { HEEL_VERSION } from "../../src/version.ts";
import { dscl, getent } from "./fake-accounts.ts";
import { type Entry, type Files, fileCommand, under } from "./fake-files.ts";

function code(ok: boolean, failure: number): number {
  if (ok) return 0;
  return failure;
}

export const SHA = (text: string) => createHash("sha256").update(text).digest("hex");
export const TARBALL = "node-v26.14.0-darwin-arm64.tar.gz";
export const TARBALL_TEXT = "pretend node";
export const CLOUDFLARED_TEXT = "pretend cloudflared";
const CLOUDFLARED_DOWNLOADS =
  "https://github.com/cloudflare/cloudflared/releases/download/2026.12.0/";

/** GitHub's answer for cloudflared's latest release, with each file's SHA-256. */
export function cloudflaredRelease(digest = `sha256:${SHA(CLOUDFLARED_TEXT)}`): string {
  const names = ["cloudflared-darwin-arm64.tgz", "cloudflared-linux-arm64"];
  return JSON.stringify({
    tag_name: "2026.12.0",
    assets: names.map((name) => ({
      name,
      browser_download_url: `${CLOUDFLARED_DOWNLOADS}${name}`,
      digest,
    })),
  });
}

export class FakeMachine {
  files: Files = new Map<string, Entry>();
  users = new Map<string, { uid: number; gid: number; home: string }>();
  groups = new Map<string, number>();
  loaded = false;
  running = false;
  answers = true;
  calls: string[][] = [];
  failOn: string | null = null;
  /** Whether the owner finishes cloudflared's sign-in. */
  signsIn = true;
  /** The commands run with their output in the terminal. */
  interactive: string[] = [];
  /** Who owned the Node that npm ran with, each time root ran npm. */
  npmNodeOwners: (number | undefined)[] = [];
  sums = `${SHA(TARBALL_TEXT)}  ${TARBALL}\n${"0".repeat(64)}  node-v26.14.0-linux-x64.tar.gz\n`;
  /** npm's answer for heel's newest release; null when npm can't be reached. */
  latest: string | null = JSON.stringify({ name: "useheel", version: HEEL_VERSION });
  /** GitHub's answer for cloudflared's latest release; null when GitHub can't be reached. */
  cloudflared: string | null = cloudflaredRelease();
  /** Every URL heel install asked for. */
  fetched: string[] = [];

  readonly os: "macos" | "linux";

  constructor(os: "macos" | "linux" = "macos") {
    this.os = os;
    this.users.set("avi", { uid: 501, gid: 20, home: "/Users/avi" });
    this.users.set("root", { uid: 0, gid: 0, home: "/var/root" });
    this.groups.set("staff", 20);
    this.dir("/Users/avi", 501);
  }

  dir(path: string, uid = 0, mode = 0o755): void {
    this.files.set(path, { text: null, uid, mode, directory: true });
  }

  file(path: string, text: string, uid = 0, mode = 0o600): void {
    this.files.set(path, { text, uid, mode, directory: false });
  }

  link(path: string, uid = 501): void {
    this.files.set(path, { text: null, uid, mode: 0o755, directory: false, link: true });
  }

  uidOf(name: string): number {
    return this.users.get(name)?.uid ?? Number.NaN;
  }

  under(path: string): string[] {
    return under(this.files, path);
  }

  ran(command: string): boolean {
    return this.calls.some((call) => call.join(" ").includes(command));
  }

  system(extra: Partial<InstallSystem> = {}): InstallSystem {
    return {
      platform: { macos: "darwin", linux: "linux" }[this.os],
      arch: "arm64",
      uid: 0,
      execPath: "/Users/avi/.nvm/versions/node/v26.14.0/bin/node",
      entry: "/Users/avi/.nvm/versions/node/v26.14.0/bin/heel",
      packageDir: "/Users/avi/.nvm/versions/node/v26.14.0/lib/node_modules/useheel",
      run: async (command, args, options) => {
        if (options?.interactive === true) this.interactive.push([command, ...args].join(" "));
        return this.run(command, [...args]);
      },
      stat: (path): FileStat | null => {
        const entry = this.files.get(path);
        if (entry === undefined) return null;
        return {
          uid: entry.uid,
          gid: 0,
          mode: entry.mode,
          directory: entry.directory,
          symlink: entry.link === true,
        };
      },
      readText: (path) => this.files.get(path)?.text ?? null,
      writeText: (path, text, mode) => {
        this.file(path, text, this.files.get(path)?.uid ?? 0, mode);
        return { ok: true };
      },
      fetchText: async (url) => {
        this.fetched.push(url);
        if (url === CLOUDFLARED_RELEASE) return this.cloudflared;
        if (url !== REGISTRY_LATEST) return this.sums;
        return this.latest;
      },
      download: async (url, dest) => {
        let text = TARBALL_TEXT;
        if (url.startsWith(CLOUDFLARED_DOWNLOADS)) text = CLOUDFLARED_TEXT;
        this.file(dest, text);
        return true;
      },
      sha256: (path) => {
        const text = this.files.get(path)?.text;
        if (text === null || text === undefined) return null;
        return SHA(text);
      },
      tempDir: () => {
        this.dir("/tmp/heel-install-1", 0, 0o700);
        return "/tmp/heel-install-1";
      },
      sleep: async () => {},
      ...extra,
    };
  }

  private run(command: string, args: string[]): RunResult {
    this.calls.push([command, ...args]);
    if (this.failOn !== null && [command, ...args].join(" ").includes(this.failOn)) {
      return { code: 1, output: "it broke" };
    }
    return this.dispatch(command, args);
  }

  private dispatch(command: string, args: string[]): RunResult {
    const ok = (output = ""): RunResult => ({ code: 0, output });
    const name = command.split("/").pop() ?? "";
    const changed = fileCommand(this.files, name, args, (user) => this.uidOf(user));
    if (changed !== null) return changed;
    switch (name) {
      case "env": {
        const program = args.findIndex((a) => !/^\w+=/.test(a));
        return this.dispatch(args[program] ?? "", args.slice(program + 1));
      }
      case "dscl":
        return dscl(this.users, this.groups, args);
      case "getent":
        return getent(this.users, this.groups, args);
      case "dseditgroup":
        this.groups.set(args.at(-1) ?? "", Number(args[3]));
        return ok();
      case "groupadd":
        this.groups.set(args.at(-1) ?? "", 990);
        return ok();
      case "sysadminctl":
        this.users.set(args[1] ?? "", {
          uid: Number(args[5]),
          gid: Number(args[7]),
          home: "/var/empty",
        });
        return ok();
      case "useradd":
        this.users.set(args.at(-1) ?? "", { uid: 990, gid: 990, home: args[4] ?? "" });
        return ok();
      case "tar": {
        const dir = args[args.indexOf("-C") + 1] ?? "";
        // Like nodejs.org's Mac tarball, its files are 501's unless tar is told otherwise.
        let uid = 501;
        if (args.includes("--no-same-owner")) uid = 0;
        if ((args[1] ?? "").endsWith(".tgz")) {
          this.file(`${dir}/cloudflared`, CLOUDFLARED_TEXT, uid, 0o755);
          return ok();
        }
        this.file(`${dir}/bin/node`, "node", uid, 0o755);
        this.file(`${dir}/bin/npm`, "npm", uid, 0o755);
        const header = "#define NODE_MAJOR_VERSION 26\n#define NODE_MINOR_VERSION 14\n";
        this.file(`${dir}/include/node/node_version.h`, header, uid, 0o644);
        return ok();
      }
      case "node": {
        const flag = (name: string) => args[args.indexOf(name) + 1];
        // Like npm, which refuses one file as both its user and global config.
        if (args.includes("--userconfig") && flag("--userconfig") === flag("--globalconfig")) {
          return { code: 1, output: `double-loading config "${flag("--userconfig")}"` };
        }
        const prefix = flag("--prefix") ?? "";
        this.npmNodeOwners.push(this.files.get(`${prefix}/bin/node`)?.uid);
        const version = (args.find((a) => a.startsWith("useheel@")) ?? "").split("@")[1];
        const pkg = `${prefix}/lib/node_modules/useheel/package.json`;
        this.file(pkg, JSON.stringify({ version }), 0, 0o644);
        this.file(`${prefix}/bin/heel`, "heel", 0, 0o755);
        return ok();
      }
      case "sudo":
        return this.sudo(args);
      case "launchctl":
        if (args[0] === "print") {
          let state = "not running";
          if (this.running) state = "running";
          return { code: code(this.loaded, 113), output: `\tstate = ${state}\n` };
        }
        if (args[0] === "bootstrap") [this.loaded, this.running] = [true, true];
        if (args[0] === "bootout") [this.loaded, this.running] = [false, false];
        if (args[0] === "kickstart") this.running = true;
        return ok();
      case "systemctl":
        if (args[0] === "is-enabled") return { code: code(this.loaded, 1), output: "" };
        if (args[0] === "is-active") return { code: code(this.running, 3), output: "" };
        if (args[0] === "enable" || args[0] === "restart")
          [this.loaded, this.running] = [true, true];
        return ok();
      case "ps":
        if (this.running)
          return ok(
            `${{ macos: "_heel", linux: "heel" }[this.os]} /opt/heel/bin/node /opt/heel/bin/heel serve\n`,
          );
        return ok("");
      default:
        return ok();
    }
  }

  private sudo(args: string[]): RunResult {
    const user = args[1] ?? "";
    if (args[2] === "/bin/ls") {
      const home = this.files.get(args[3] ?? "");
      const locked =
        home !== undefined && home.uid !== this.uidOf(user) && (home.mode & 0o077) === 0;
      return { code: code(!locked, 1), output: "" };
    }
    if (args.includes("login")) {
      // Like cloudflared tunnel login: once the owner signs in, the login lands in $HOME.
      if (!this.signsIn) return { code: 1, output: "" };
      const home = (args.find((a) => a.startsWith("HOME=")) ?? "").slice("HOME=".length);
      this.file(`${home}/.cloudflared/cert.pem`, "cert", this.uidOf(user), 0o600);
      return { code: 0, output: "" };
    }
    const home = (args.find((a) => a.startsWith("HEEL_HOME=")) ?? "").slice("HEEL_HOME=".length);
    const command = args[args.indexOf("/opt/heel/bin/heel") + 1];
    if (command === "status") return { code: code(this.running && this.answers, 69), output: "" };
    if (command === "stop") return { code: 0, output: "heel isn't running." };
    if (command === "init") {
      const uid = this.uidOf(user);
      this.file(`${home}/master.key`, "new key", uid);
      let yaml = "listen:\n  human: 127.0.0.1:7301\n";
      if (args.includes("cloudflare"))
        yaml += "tunnel:\n  cloudflare:\n    config: cloudflared.yml\n";
      this.file(`${home}/heel.yaml`, yaml, uid);
    }
    return { code: 0, output: "" };
  }
}
