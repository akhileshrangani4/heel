/**
 * What a caller asks the sandbox runner for (`SandboxSpec` and its parts),
 * and the facts about the host a plan depends on. plan.ts turns them into a
 * bwrap command line and seatbelt-plan.ts into a Seatbelt profile, after
 * validate-spec.ts has checked them.
 */
import type { CredentialAuth } from "./credential-auth.ts";
import type { SeccompArch } from "./seccomp.ts";

export const DEFAULT_LIMITS: SandboxLimits = {
  wallTimeMs: 10 * 60 * 1000,
  memoryBytes: 1024 * 1024 * 1024,
  maxProcesses: 256,
  maxOutputBytes: 16 * 1024 * 1024,
};

/** The longest delay a Node timer supports (2^31 - 1 ms, about 24.8 days). */
export const MAX_WALL_TIME_MS = 2_147_483_647;

export interface SandboxLimits {
  /** Killed after this long. */
  readonly wallTimeMs: number;
  /** RLIMIT_DATA: heap and anonymous mappings. */
  readonly memoryBytes: number;
  /** RLIMIT_NPROC inside the sandbox's user namespace. */
  readonly maxProcesses: number;
  /** Killed once stdout or stderr passes this many bytes. */
  readonly maxOutputBytes: number;
}

/** A file heel writes into the sandbox, read-only at `/heel/run/<name>`. */
export interface SandboxFile {
  readonly name: string;
  readonly content: string | Uint8Array;
}

export type SandboxNetwork =
  /** No network namespace route out; loopback only. */
  | { readonly kind: "none" }
  /** Only through heel's egress proxy, to the listed `host[:port]` entries (port 443 by default). */
  | {
      readonly kind: "egress";
      readonly allow: readonly string[];
      /** Hosts heel's proxy adds the credential for; the program holds only the placeholder. */
      readonly inject?: CredentialInjection;
    };

/**
 * How the egress proxy adds a credential the sandbox never holds. The program
 * is given `placeholder` where it expects the credential; for requests to
 * `hosts`, heel swaps it for the real one in the auth position only.
 */
export interface CredentialInjection {
  /** `host[:port]` entries, each also in `allow`. */
  readonly hosts: readonly string[];
  readonly auth: CredentialAuth;
  /** From `newPlaceholder()`; the only form of the credential the sandbox sees. */
  readonly placeholder: string;
  /** Read by heel's proxy for each request, on the host side; never inside the sandbox. */
  readonly credential: () => Promise<string>;
}

/** What a caller asks for. Paths are absolute and already resolved (no symlinks). */
export interface SandboxSpec {
  /** Absolute path of the program; never looked up on PATH, never run through a shell. */
  readonly binary: string;
  readonly args: readonly string[];
  /** The agent's work root, mounted read-write at the same path. */
  readonly workRoot: string;
  /** Where the program starts; must sit inside `workRoot`. */
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Credential variables. Each value is also scrubbed from the output. */
  readonly secretEnv?: Readonly<Record<string, string>>;
  readonly files?: readonly SandboxFile[];
  /** More values to scrub from the output, e.g. the token inside a generated kubeconfig. */
  readonly secrets?: readonly string[];
  /** Extra host paths to expose read-only at the same path (e.g. a runtime outside `/usr`). */
  readonly readOnlyPaths?: readonly string[];
  readonly network?: SandboxNetwork;
  readonly limits?: Partial<SandboxLimits>;
  /** `null` (the default) gives the program `/dev/null`; `pipe` hands the caller its stdin. */
  readonly stdin?: "null" | "pipe";
  /**
   * Whether the sandbox gets a `/proc` (default true). A program holding a
   * credential in its environment can read it back from
   * `/proc/self/environ`, and so can any file argument that names it or a
   * symlink to it, so `heel run` turns it off.
   */
  readonly proc?: boolean;
}

/** A top-level host directory the sandbox mirrors: a symlink into `/usr`, or a real directory. */
export type SystemDir =
  | { readonly path: string; readonly kind: "symlink"; readonly target: string }
  | { readonly path: string; readonly kind: "dir" };

/** Facts about the host the plan depends on, gathered once by `detectSandboxHost`. */
export type SandboxHost = BwrapHost | SeatbeltHost;

/** Linux: bubblewrap with namespaces, seccomp and prlimit. */
export interface BwrapHost {
  readonly kind: "bwrap";
  readonly bwrap: string;
  readonly prlimit: string;
  /** The Node binary that runs the egress relay inside the sandbox. */
  readonly node: string;
  /** The relay script (`relay.ts`). */
  readonly relay: string;
  readonly arch: SeccompArch;
  readonly systemDirs: readonly SystemDir[];
}

/** macOS: Apple's Seatbelt through `sandbox-exec`, with a deny-by-default profile (seatbelt-profile.ts). */
export interface SeatbeltHost {
  readonly kind: "seatbelt";
  readonly sandboxExec: string;
  /** The Node binary heel runs on; code mode starts its worker with it. */
  readonly node: string;
  /** Real paths no sandbox may read, write or stat, whatever else it is granted: heel's home. */
  readonly protect: readonly string[];
}

export class SandboxSpecError extends Error {
  override readonly name = "SandboxSpecError";
}
