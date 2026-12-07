import type { CliIo } from "../../src/cli/common.ts";
import type { Host } from "../../src/cli/escalate/host.ts";
import type { WindowsHost } from "../../src/cli/escalate/windows-host.ts";
import { launcherText } from "../../src/cli/install/launcher.ts";
import type { Layout } from "../../src/cli/install/layout.ts";
import type { FileStat } from "../../src/cli/install/system.ts";
import { main } from "../../src/cli/main.ts";
import { HEEL_VERSION } from "../../src/version.ts";

/** Where npm under nvm puts heel's package, the person's own heel. */
export const NVM_HEEL = "/Users/avi/.nvm/versions/node/v26.14.0/lib/node_modules/useheel";

/**
 * A machine where `sudo heel install` set heel up (macOS's layout unless
 * told otherwise), as the person's heel sees it. `sudo` is never run: each
 * call is recorded, and with `child` set, the heel it names runs in this
 * process instead, as heel's user would, so both halves of a command are
 * real.
 */

type Entry = FileStat & { real?: string };

export interface Ran {
  command: string;
  args: string[];
  capture: boolean;
}

/** What `sudo … env -i <env> node heel <argv>` asked for. */
export interface Child {
  env: Record<string, string>;
  argv: string[];
}

/** Pure: the environment and heel arguments in a sudo line heel built. */
export function childOf(args: readonly string[]): Child {
  const at = args.indexOf("/usr/bin/env");
  const node = args.indexOf("/opt/heel/bin/node");
  const env: Record<string, string> = {};
  for (const pair of args.slice(at + 2, node)) {
    const eq = pair.indexOf("=");
    env[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return { env, argv: args.slice(node + 2) };
}

export class FakeHost implements Host {
  platform: string;
  uid = 501;
  /** On Windows, the SID of the account running heel; unset, heel can't read it. */
  windowsSid?: () => string | null;
  windows?: WindowsHost;
  /** The person's own heel, from npm under nvm, unless a test runs the install's. */
  packageDir = NVM_HEEL;
  hasTerminal = true;
  files = new Map<string, Entry>();
  /** What files say, beside heel's package.json. */
  texts = new Map<string, string>();
  calls: Ran[] = [];
  /** Runs the heel a sudo line names; without one, every call exits `code`. */
  child: ((child: Child, capture: boolean) => Promise<{ code: number; stdout: string }>) | null =
    null;
  code = 0;
  /** heel's version in /opt/heel. */
  version = HEEL_VERSION;

  constructor(os: "macos" | "linux" = "macos") {
    this.platform = { macos: "darwin", linux: "linux" }[os];
    for (const dir of ["/", "/opt", "/opt/heel", "/opt/heel/bin", "/opt/heel/lib"]) this.dir(dir);
    const pkg = "/opt/heel/lib/node_modules/useheel";
    for (const dir of ["/opt/heel/lib/node_modules", pkg, `${pkg}/bin`]) this.dir(dir);
    this.file("/opt/heel/bin/node");
    this.file(`${pkg}/bin/heel.js`, 0, 0o644);
    this.files.set("/opt/heel/bin/heel", {
      uid: 0,
      gid: 0,
      mode: 0o755,
      directory: false,
      symlink: true,
      real: `${pkg}/bin/heel.js`,
    });
    const home = { macos: "/var/heel", linux: "/var/lib/heel" }[os];
    this.dir(home, 450, 0o700);
  }

  dir(path: string, uid = 0, mode = 0o755): void {
    this.files.set(path, { uid, gid: 0, mode, directory: true, symlink: false });
  }

  file(path: string, uid = 0, mode = 0o755): void {
    this.files.set(path, { uid, gid: 0, mode, directory: false, symlink: false });
  }

  stat(path: string): FileStat | null {
    const entry = this.files.get(path);
    if (entry === undefined) return null;
    const { real: _real, ...stat } = entry;
    return stat;
  }

  realpath(path: string): string | null {
    const entry = this.files.get(path);
    if (entry === undefined) return null;
    return entry.real ?? path;
  }

  readText(path: string): string | null {
    if (path !== "/opt/heel/lib/node_modules/useheel/package.json") {
      return this.texts.get(path) ?? null;
    }
    return JSON.stringify({ name: "useheel", version: this.version });
  }

  /** The launcher `sudo heel install` puts on the PATH, root's, as it writes it. */
  addLauncher(layout: Layout): void {
    for (const dir of ["/usr", "/usr/local", "/usr/local/bin"]) this.dir(dir);
    this.file(layout.launcher, 0, 0o755);
    this.texts.set(layout.launcher, launcherText(layout));
  }

  terminal(): boolean {
    return this.hasTerminal;
  }

  async run(command: string, args: readonly string[], options: { capture: boolean }) {
    this.calls.push({ command, args: [...args], capture: options.capture });
    if (this.child === null) return { code: this.code, stdout: "" };
    return this.child(childOf(args), options.capture);
  }
}

/** An io for the person's heel, with this host; what it printed is in `out`. */
export function personIo(host: Host, extra: Partial<CliIo> = {}) {
  const out = { stdout: "", stderr: "" };
  const io: CliIo = {
    env: {},
    stdin: (async function* () {})(),
    stdout: { write: (text: string) => (out.stdout += text) },
    stderr: { write: (text: string) => (out.stderr += text) },
    cwd: () => "/Users/avi/code",
    host,
    ...extra,
  };
  return { io, out };
}

/**
 * Runs the child heel in this process, as heel's user would, against `home`
 * (standing in for /var/heel). It gets its own app runner and Claude Code
 * settings, so a test can show it never touched either.
 */
export function inProcessChild(home: string, childSettings: string, appCalls: string[][]) {
  return async (child: Child, capture: boolean) => {
    let stdout = "";
    const io: CliIo = {
      env: { ...child.env, HEEL_HOME: home },
      stdin: (async function* () {})(),
      stdout: { write: (text: string) => (stdout += text) },
      stderr: { write: () => true },
      exec: async (command, args) => {
        appCalls.push([command, ...args]);
        return { code: 0, output: "" };
      },
      claudeSettings: childSettings,
    };
    const code = await main(child.argv, io);
    if (capture) return { code, stdout };
    return { code, stdout: "" };
  };
}
