/**
 * The `sandbox-exec` invocation for one sandboxed process on macOS, built by
 * a pure function next to bwrap's `planSandbox`, so every grant is
 * table-testable without Seatbelt.
 *
 * Without a mount namespace nothing can appear at `/heel/run` or `/heel/home`,
 * so each run gets a private 0700 directory of its own (`SeatbeltDirs`): the
 * program's HOME and TMPDIR, and the read-only files heel writes for it (the
 * CA bundle, a generated config). A reference to `/heel/run/` in a spec's
 * environment or a text file is rewritten to the run's real directory, so a
 * definition writes one spec for both backends.
 *
 * What Seatbelt doesn't give, compared with bwrap: no PID namespace. Killing
 * the run kills its process group, which a program can leave with `setsid`,
 * and any process of the same user can read a running program's environment
 * (`sysctl` KERN_PROCARGS2, which Seatbelt doesn't mediate). So a spec with
 * credential variables (`secretEnv`) is refused here: only a placeholder,
 * with the credential added at heel's proxy, may run. heel applies no memory
 * or process limits on macOS; the wall-time and output limits and output
 * scrubbing are the same.
 */
import { join } from "node:path";
import { sandboxEnv, secretsOf } from "./env.ts";
import { SANDBOX_CA_FILE, SANDBOX_RUN } from "./layout.ts";
import { folded, seatbeltProfile } from "./seatbelt-profile.ts";
import {
  DEFAULT_LIMITS,
  type SandboxLimits,
  type SandboxSpec,
  SandboxSpecError,
  type SeatbeltHost,
} from "./spec.ts";
import { isUnder, validateLimits, validateSpec } from "./validate-spec.ts";

/** The run's private directory and what's in it. Real paths. */
export interface SeatbeltDirs {
  readonly root: string;
  readonly home: string;
  readonly tmp: string;
  readonly run: string;
}

export function seatbeltDirs(root: string): SeatbeltDirs {
  return { root, home: join(root, "home"), tmp: join(root, "tmp"), run: join(root, "run") };
}

export interface SeatbeltPlanInput {
  readonly dirs: SeatbeltDirs;
  /** The egress proxy's loopback port, exactly when the spec asks for egress. */
  readonly proxyPort?: number;
  /**
   * The CA bundle (PEM) the program trusts, exactly when the spec asks for
   * egress: the profile grants no trust service, so Go and others verify
   * from this file.
   */
  readonly trust?: string;
  /** Where a path really is; Seatbelt checks real paths, not the links to them. */
  readonly realPath: (path: string) => string;
  /** Library trees the binary loads from (Homebrew's, a Node build's prefix). */
  readonly libraryTrees?: readonly string[];
  /** Single files the binary reads at startup (Node's OpenSSL config). */
  readonly libraryFiles?: readonly string[];
}

/** A file heel writes into the run's directory before the program starts. */
export interface SeatbeltFile {
  readonly path: string;
  readonly data: Uint8Array;
}

export interface SeatbeltPlan {
  /** `sandbox-exec`'s argv: the profile file, then the program, never through a shell. */
  readonly argv: readonly string[];
  readonly profile: string;
  /** Where heel writes `profile`, inside the run's directory. */
  readonly profilePath: string;
  /** The program's whole environment. */
  readonly env: Readonly<Record<string, string>>;
  readonly files: readonly SeatbeltFile[];
  readonly limits: SandboxLimits;
  readonly secrets: readonly string[];
}

export const PROFILE_FILE = "profile.sb";
/** Homebrew's tools first, as a Mac user's shell has them, so `#!/usr/bin/env node` finds its Node. */
export const SEATBELT_PATH_ENV = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

/**
 * Throws `SandboxSpecError` for anything that would weaken the sandbox,
 * including a grant that would cover heel's own state.
 */
export function planSeatbelt(
  host: SeatbeltHost,
  spec: SandboxSpec,
  input: SeatbeltPlanInput,
): SeatbeltPlan {
  validateSpec(spec);
  const limits = { ...DEFAULT_LIMITS, ...spec.limits };
  validateLimits(limits);
  const egress = spec.network?.kind === "egress";
  if (egress !== (input.proxyPort !== undefined)) {
    throw new SandboxSpecError("an egress proxy port is needed exactly when the network is egress");
  }
  if (egress !== (input.trust !== undefined)) {
    throw new SandboxSpecError("a CA bundle is needed exactly when the network is egress");
  }
  if (Object.keys(spec.secretEnv ?? {}).length > 0) {
    throw new SandboxSpecError(
      "on macOS any program of heel's user can read a credential variable while it runs; name the credential hosts so heel's proxy adds it instead",
    );
  }
  const real = input.realPath;
  const { dirs } = input;
  const workRoot = real(spec.workRoot);
  const readTrees = (spec.readOnlyPaths ?? []).map(real);
  const libraryTrees = (input.libraryTrees ?? []).map(real);
  for (const grant of [workRoot, ...readTrees, ...libraryTrees, dirs.root]) {
    // Without case, as Seatbelt and a Mac's disk compare: `/Users/X/.heel` is `/Users/x/.heel`.
    const covered = host.protect.find((path) => isUnder(folded(path), folded(grant)));
    if (covered !== undefined) {
      throw new SandboxSpecError(`${grant} would expose heel's own files at ${covered}`);
    }
  }

  const files: SeatbeltFile[] = (spec.files ?? []).map((file) => ({
    path: join(dirs.run, file.name),
    data: fileBytes(file.content, dirs.run),
  }));
  if (input.trust !== undefined) {
    files.push({ path: join(dirs.run, SANDBOX_CA_FILE), data: Buffer.from(input.trust, "utf8") });
  }
  const profile = seatbeltProfile({
    readTrees: [...readTrees, ...libraryTrees, dirs.run],
    readFiles: [spec.binary, real(spec.binary), ...(input.libraryFiles ?? []).map(real)],
    writeTrees: [dirs.home, dirs.tmp],
    workRoot,
    protect: host.protect,
    ...(input.proxyPort !== undefined && { proxyPort: input.proxyPort }),
  });
  const env = sandboxEnv(rewriteSpecEnv(spec, dirs.run), egress, input.trust !== undefined, {
    path: SEATBELT_PATH_ENV,
    home: dirs.home,
    tmp: dirs.tmp,
    caPath: join(dirs.run, SANDBOX_CA_FILE),
    proxy: `http://127.0.0.1:${input.proxyPort ?? 0}`,
  });
  const profilePath = join(dirs.root, PROFILE_FILE);
  return {
    argv: ["-f", profilePath, spec.binary, ...spec.args],
    profile,
    profilePath,
    env,
    files,
    limits,
    secrets: secretsOf(spec),
  };
}

/** Pure: `/heel/run/…` in `text` pointed at the run's real directory. */
export function rewriteRunPaths(text: string, run: string): string {
  return text.replaceAll(`${SANDBOX_RUN}/`, `${run}/`);
}

/** The spec with `/heel/run/` rewritten in its plain variables; credential variables are left alone. */
function rewriteSpecEnv(spec: SandboxSpec, run: string): SandboxSpec {
  if (spec.env === undefined) return spec;
  const env = Object.fromEntries(
    Object.entries(spec.env).map(([name, value]) => [name, rewriteRunPaths(value, run)]),
  );
  return { ...spec, env };
}

function fileBytes(content: string | Uint8Array, run: string): Uint8Array {
  if (typeof content === "string") return Buffer.from(rewriteRunPaths(content, run), "utf8");
  return content;
}
