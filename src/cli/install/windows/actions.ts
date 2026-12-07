/** What a Windows install step does; `apply.ts` carries each out. */

/** A program by absolute path, with no shell, and only the install's own environment. */
export interface WinRun {
  kind: "run";
  command: string;
  args: readonly string[];
  /** Added to the install's environment (`childEnv`). */
  env?: Readonly<Record<string, string>>;
  /** Exit codes that count as done, besides 0. */
  okCodes?: readonly number[];
  /** When the output says this, nothing changed, and the step says `say` instead. */
  unchanged?: { when: string; say: string };
  /** Tries again this many times, a second apart, before it counts as failed. */
  retries?: number;
}

export type WinAction =
  | WinRun
  | { kind: "write"; path: string; text: string }
  | { kind: "mkdir"; path: string }
  | { kind: "remove"; path: string }
  /** `from` renamed to `to`, after `to` is removed. */
  | { kind: "swap"; from: string; to: string }
  /** Node 26 from nodejs.org, checked against SHASUMS256.txt, unpacked into `dest`. */
  | { kind: "node"; arch: string; dest: string }
  /** WinSW at the version heel pins, checked against the SHA-256 heel pins. */
  | { kind: "winsw"; arch: "x64" | "arm64"; dest: string }
  /** `from` copied into `to`, `last` last; refuses links and junctions. */
  | { kind: "copy"; from: string; to: string; last: string }
  /** Each file that mentions `from` has it replaced with `to`. */
  | { kind: "rewrite"; files: readonly string[]; from: string; to: string };

export interface WinStep {
  id: string;
  title: string;
  actions: readonly WinAction[];
}

export function winRun(
  command: string,
  args: readonly string[],
  extra: Omit<WinRun, "kind" | "command" | "args"> = {},
): WinRun {
  return { kind: "run", command, args, ...extra };
}
