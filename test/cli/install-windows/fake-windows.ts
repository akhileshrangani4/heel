import type { WindowsState } from "../../../src/cli/install/windows/probe.ts";
import type { RunResult, WindowsSystem } from "../../../src/cli/install/windows/system.ts";

export const ROOTS = {
  programFiles: "C:\\Program Files",
  programData: "C:\\ProgramData",
  system32: "C:\\Windows\\System32",
};

export const HEEL_SID = "S-1-5-80-2307598178-4101535963-2471948179-256226450-3810613208";
export const PERSON_SID = "S-1-5-21-1004336348-1177238915-682003330-1001";

export interface Ran {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
}

/**
 * A Windows machine in memory: files are a map, and each program run is
 * answered by `answer`, which sees the command's file name and its args.
 */
export class FakeWindows implements WindowsSystem {
  arch = "x64";
  files = new Map<string, string>();
  dirs = new Set<string>();
  ran: Ran[] = [];
  downloads = new Map<string, string>();
  answer: (exe: string, args: readonly string[]) => RunResult = () => ({ code: 0, output: "" });

  run(command: string, args: readonly string[], env: Readonly<Record<string, string>>) {
    this.ran.push({ command, args, env });
    const exe = command.slice(command.lastIndexOf("\\") + 1).toLowerCase();
    return Promise.resolve(this.answer(exe, args));
  }
  exists(path: string): boolean {
    if (this.files.has(path) || this.dirs.has(path)) return true;
    for (const file of this.files.keys()) if (file.startsWith(`${path}\\`)) return true;
    return false;
  }
  readText(path: string): string | null {
    return this.files.get(path) ?? null;
  }
  writeText(path: string, text: string) {
    this.files.set(path, text);
    return { ok: true as const };
  }
  fetchText(url: string): Promise<string | null> {
    return Promise.resolve(this.downloads.get(url) ?? null);
  }
  download(url: string, dest: string): Promise<boolean> {
    const body = this.downloads.get(url);
    if (body === undefined) return Promise.resolve(false);
    this.files.set(dest, body);
    return Promise.resolve(true);
  }
  sha256(path: string): string | null {
    const text = this.files.get(path);
    if (text === undefined) return null;
    // The fake's files hold their hash as their text.
    return text;
  }
  tempDir(parent: string): string {
    const dir = `${parent}\\heel-install-1`;
    this.dirs.add(dir);
    return dir;
  }
  removeTree(path: string) {
    for (const key of [...this.files.keys()]) {
      if (key === path || key.startsWith(`${path}\\`)) this.files.delete(key);
    }
    for (const key of [...this.dirs]) {
      if (key === path || key.startsWith(`${path}\\`)) this.dirs.delete(key);
    }
    return { ok: true as const };
  }
  makeDir(path: string) {
    this.dirs.add(path);
    return { ok: true as const };
  }
  copyFile(from: string, to: string) {
    this.files.set(to, this.files.get(from) ?? "");
    return { ok: true as const };
  }
  rename(from: string, to: string) {
    for (const [key, value] of [...this.files]) {
      if (key.startsWith(`${from}\\`)) {
        this.files.delete(key);
        this.files.set(`${to}${key.slice(from.length)}`, value);
      }
    }
    this.dirs.delete(from);
    this.dirs.add(to);
    return { ok: true as const };
  }
  copyTree(from: string, to: string) {
    for (const [key, value] of [...this.files]) {
      if (key.startsWith(`${from}\\`)) this.files.set(`${to}${key.slice(from.length)}`, value);
    }
    return { ok: true as const };
  }
  sleep(): Promise<void> {
    return Promise.resolve();
  }
}

/** A machine as Windows leaves it: nothing of heel's, run elevated by a person. */
export function freshState(overrides: Partial<WindowsState> = {}): WindowsState {
  return {
    elevated: true,
    sid: PERSON_SID,
    profile: "C:\\Users\\ada",
    node: null,
    heelVersion: null,
    winsw: null,
    serviceXml: null,
    launcher: null,
    onPath: false,
    service: { exists: false, running: false, account: null, sid: null },
    data: { exists: false, closed: false, key: null },
    ownerHeel: null,
    ...overrides,
  };
}
