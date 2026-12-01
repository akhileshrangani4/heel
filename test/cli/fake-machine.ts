import { createHash } from "node:crypto";
import type { FileStat, InstallSystem, RunResult } from "../../src/cli/install/system.ts";

/**
 * A pretend Mac or Linux box for `sudo heel install`: users, groups, files
 * and a service, changed by the same commands the real one would run. No
 * test ever touches the real machine.
 */

interface Entry {
  text: string | null;
  uid: number;
  mode: number;
  directory: boolean;
}

/** 0 when `ok`, else `failure`. */
function code(ok: boolean, failure: number): number {
  if (ok) return 0;
  return failure;
}

export const SHA = (text: string) => createHash("sha256").update(text).digest("hex");
export const TARBALL = "node-v26.14.0-darwin-arm64.tar.gz";
export const TARBALL_TEXT = "pretend node";

export class FakeMachine {
  files = new Map<string, Entry>();
  users = new Map<string, { uid: number; gid: number; home: string }>();
  groups = new Map<string, number>();
  loaded = false;
  answers = true;
  calls: string[][] = [];
  failOn: string | null = null;
  sums = `${SHA(TARBALL_TEXT)}  ${TARBALL}\n${"0".repeat(64)}  node-v26.14.0-linux-x64.tar.gz\n`;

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

  uidOf(name: string): number {
    return this.users.get(name)?.uid ?? Number.NaN;
  }

  under(path: string): string[] {
    return [...this.files.keys()].filter((p) => p === path || p.startsWith(`${path}/`));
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
      run: async (command, args) => this.run(command, [...args]),
      stat: (path): FileStat | null => {
        const entry = this.files.get(path);
        if (entry === undefined) return null;
        return {
          uid: entry.uid,
          gid: 0,
          mode: entry.mode,
          directory: entry.directory,
          symlink: false,
        };
      },
      readText: (path) => this.files.get(path)?.text ?? null,
      writeText: (path, text, mode) => {
        this.file(path, text, this.files.get(path)?.uid ?? 0, mode);
        return { ok: true };
      },
      fetchText: async () => this.sums,
      download: async (_url, dest) => {
        this.file(dest, TARBALL_TEXT);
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
    const ok = (output = ""): RunResult => ({ code: 0, output });
    const name = command.split("/").pop();
    switch (name) {
      case "dscl":
        return this.dscl(args);
      case "getent":
        return this.getent(args);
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
      case "mkdir":
        for (const path of args.slice(1)) {
          const parts = path.split("/");
          for (let i = 2; i <= parts.length; i++) {
            const p = parts.slice(0, i).join("/");
            if (!this.files.has(p)) this.dir(p);
          }
        }
        return ok();
      case "chown": {
        const [owner = "", path = ""] = args.filter((a) => !a.startsWith("-"));
        const uid = this.uidOf(owner.split(":")[0] ?? "");
        for (const p of this.under(path)) (this.files.get(p) as Entry).uid = uid;
        return ok();
      }
      case "chmod": {
        const recursive = args[0] === "-R";
        const [how = "", ...paths] = args.filter((a) => a !== "-R");
        for (const path of paths) {
          let paths = [path];
          if (recursive) paths = this.under(path);
          for (const p of paths) {
            const entry = this.files.get(p);
            if (entry === undefined) continue;
            if (how === "700") entry.mode = 0o700;
            if (how === "go-rwx") entry.mode &= 0o700;
            if (how === "go-w") entry.mode &= ~0o022;
          }
        }
        return ok();
      }
      case "cp":
        return this.cp(args);
      case "rm":
        for (const p of this.under(args.at(-1) ?? "")) this.files.delete(p);
        return ok();
      case "tar":
        this.dir("/opt/heel", 501);
        this.file("/opt/heel/bin/node", "node", 501, 0o755);
        this.file("/opt/heel/bin/npm", "npm", 501, 0o755);
        this.file(
          "/opt/heel/include/node/node_version.h",
          "#define NODE_MAJOR_VERSION 26\n#define NODE_MINOR_VERSION 14\n",
          501,
        );
        return ok();
      case "node":
        this.file(
          "/opt/heel/lib/node_modules/useheel/package.json",
          JSON.stringify({ version: (args.at(-1) ?? "").split("@")[1] }),
          0,
          0o644,
        );
        this.file("/opt/heel/bin/heel", "heel", 0, 0o755);
        return ok();
      case "sudo":
        return this.sudo(args);
      case "launchctl":
        if (args[0] === "print") return { code: code(this.loaded, 113), output: "" };
        if (args[0] === "bootstrap") this.loaded = true;
        if (args[0] === "bootout") this.loaded = false;
        return ok();
      case "systemctl":
        if (args[0] === "is-active") return { code: code(this.loaded, 3), output: "" };
        if (args[0] === "enable") this.loaded = true;
        return ok();
      case "ps":
        if (this.loaded)
          return ok(
            `${{ macos: "_heel", linux: "heel" }[this.os]} /opt/heel/bin/node /opt/heel/bin/heel serve\n`,
          );
        return ok("");
      default:
        return ok();
    }
  }

  private dscl(args: string[]): RunResult {
    const [, verb, record = ""] = args;
    const [, kind, name = ""] = record.split("/");
    if (verb === "-create") {
      const user = this.users.get(name);
      if (user !== undefined) user.home = args.at(-1) ?? "";
      return { code: 0, output: "" };
    }
    if (verb === "-list" && kind === "Users") {
      return {
        code: 0,
        output: [...this.users.entries()].map(([n, u]) => `${n} ${u.uid}`).join("\n"),
      };
    }
    if (verb === "-list") {
      return {
        code: 0,
        output: [...this.groups.entries()].map(([n, g]) => `${n} ${g}`).join("\n"),
      };
    }
    if (kind === "Groups") {
      const gid = this.groups.get(name);
      if (gid === undefined) return { code: 56, output: "eDSRecordNotFound" };
      return { code: 0, output: `PrimaryGroupID: ${gid}` };
    }
    const user = this.users.get(name);
    if (user === undefined) return { code: 56, output: "eDSRecordNotFound" };
    return {
      code: 0,
      output: `NFSHomeDirectory: ${user.home}\nPrimaryGroupID: ${user.gid}\nUniqueID: ${user.uid}`,
    };
  }

  private getent(args: string[]): RunResult {
    const [db, name = ""] = args;
    if (db === "group") {
      const gid = this.groups.get(name);
      if (gid === undefined) return { code: 2, output: "" };
      return { code: 0, output: `${name}:x:${gid}:` };
    }
    const user = this.users.get(name);
    if (user === undefined) return { code: 2, output: "" };
    return { code: 0, output: `${name}:x:${user.uid}:${user.gid}::${user.home}:/bin/sh` };
  }

  private cp(args: string[]): RunResult {
    const [source = "", dest = ""] = args.filter((a) => !a.startsWith("-"));
    if (source.endsWith("/.")) {
      const from = source.slice(0, -2);
      const to = dest.replace(/\/$/, "");
      for (const p of this.under(from)) {
        if (p === from) continue;
        this.files.set(`${to}${p.slice(from.length)}`, { ...(this.files.get(p) as Entry) });
      }
      return { code: 0, output: "" };
    }
    this.files.set(dest, { ...(this.files.get(source) as Entry), uid: 0 });
    return { code: 0, output: "" };
  }

  private sudo(args: string[]): RunResult {
    const user = args[1] ?? "";
    if (args[2] === "/bin/ls") {
      const home = this.files.get(args[3] ?? "");
      const locked =
        home !== undefined && home.uid !== this.uidOf(user) && (home.mode & 0o077) === 0;
      return { code: code(!locked, 1), output: "" };
    }
    const home = (args.find((a) => a.startsWith("HEEL_HOME=")) ?? "").slice("HEEL_HOME=".length);
    const command = args[args.indexOf("/opt/heel/bin/heel") + 1];
    if (command === "status") return { code: code(this.loaded && this.answers, 69), output: "" };
    if (command === "stop") return { code: 0, output: "heel isn't running." };
    if (command === "init") {
      const uid = this.uidOf(user);
      this.file(`${home}/master.key`, "new key", uid);
      this.file(`${home}/heel.yaml`, "listen:\n  human: 127.0.0.1:7301\n", uid);
    }
    return { code: 0, output: "" };
  }
}
